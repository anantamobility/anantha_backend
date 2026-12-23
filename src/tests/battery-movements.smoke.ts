// End-to-end smoke test for battery list/history and install/remove over HTTP.
// Runs against the local DB from .env; creates its own vehicles and batteries
// and deletes them in afterAll.
//
//   npm run test:smoke
//
// Needs: migrations applied and seeded (npm run seed).
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../app.js";
import prisma from "../database/prismaClient.js";

const PHONE = process.env.PHONE ?? "1234567890";
const PASSWORD = process.env.PASSWORD ?? "supersecret123";
const MISSING_ID = "0199f5a0-0000-7000-8000-000000000999";

let token = "";
let singleVehicleId = "";
let doubleVehicleId = "";
let inactiveVehicleId = "";
const vehicleIds: string[] = [];
const batteryIds: string[] = [];
const battery: Record<string, string> = {};
const batteryNumber: Record<string, string> = {};

const auth = () => ({ authorization: `Bearer ${token}` });

async function createVehicle(
  registrationNumber: string,
  batteryType: "SINGLE_BATTERY" | "DOUBLE_BATTERY",
  isActive = true
) {
  const res = await request(app)
    .post("/vehicles")
    .set(auth())
    .send({ registrationNumber, batteryType, isActive });
  expect(res.status, res.text).toBe(201);
  vehicleIds.push(res.body.data.vehicle.id);
  return res.body.data.vehicle.id as string;
}

async function createBattery(batteryNumber: string) {
  const res = await request(app)
    .post("/batteries")
    .set(auth())
    .send({ batteryNumber });
  expect(res.status, res.text).toBe(201);
  batteryIds.push(res.body.data.battery.id);
  return res.body.data.battery.id as string;
}

const install = (batteryId: string, vehicleId: string, slot: number, extra = {}) =>
  request(app)
    .post("/battery-movements/install")
    .set(auth())
    .send({ batteryId, vehicleId, slot, ...extra });

beforeAll(async () => {
  const login = await request(app)
    .post("/auth/login")
    .send({ phone: PHONE, password: PASSWORD });
  expect(login.status, login.text).toBe(200);
  token = login.body.accessToken;

  const suffix = Date.now().toString(36).slice(-6).toUpperCase();
  singleVehicleId = await createVehicle(`BSA${suffix}`, "SINGLE_BATTERY");
  doubleVehicleId = await createVehicle(`BSB${suffix}`, "DOUBLE_BATTERY");
  inactiveVehicleId = await createVehicle(`BSI${suffix}`, "SINGLE_BATTERY", false);

  for (const index of [1, 2, 3, 4, 5]) {
    batteryNumber[String(index)] = `BAT-${index}-${suffix}`;
    battery[String(index)] = await createBattery(batteryNumber[String(index)]);
  }
});

afterAll(async () => {
  if (batteryIds.length > 0 || vehicleIds.length > 0) {
    const movements = await prisma.batteryMovement.findMany({
      where: {
        OR: [{ batteryId: { in: batteryIds } }, { vehicleId: { in: vehicleIds } }],
      },
      select: { id: true },
    });
    const movementIds = movements.map((movement) => movement.id);
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { resource: "BatteryMovement", resourceId: { in: movementIds } },
          { resource: "Battery", resourceId: { in: batteryIds } },
          { resource: "Vehicle", resourceId: { in: vehicleIds } },
        ],
      },
    });
    await prisma.batteryMovement.deleteMany({ where: { id: { in: movementIds } } });
    await prisma.battery.deleteMany({ where: { id: { in: batteryIds } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  }
  await prisma.$disconnect();
});

describe("battery movements", () => {
  it("creates batteries, rejects duplicates, and lists all", async () => {
    const duplicate = await request(app)
      .post("/batteries")
      .set(auth())
      .send({ batteryNumber: batteryNumber["1"] });
    expect(duplicate.status, duplicate.text).toBe(409);

    const list = await request(app).get("/batteries").set(auth());
    expect(list.status, list.text).toBe(200);
    const listed = list.body.data.batteries as {
      id: string;
      activeMovement: unknown;
    }[];
    for (const id of Object.values(battery)) {
      const row = listed.find((item) => item.id === id);
      expect(row).toBeTruthy();
      expect(row!.activeMovement).toBeNull();
    }

    const missingHistory = await request(app)
      .get(`/batteries/${MISSING_ID}/movements`)
      .set(auth());
    expect(missingHistory.status, missingHistory.text).toBe(404);
  });

  it("installs one battery on the single-battery vehicle slot 1", async () => {
    const res = await install(battery[1], singleVehicleId, 1, {
      reason: "first install",
    });
    expect(res.status, res.text).toBe(201);
    const movement = res.body.data.movement;
    expect(movement.status).toBe("ACTIVE");
    expect(movement.slot).toBe(1);
    expect(movement.installedById).toBeTruthy();
    expect(movement.startDate).toBeTruthy();
    expect(movement.reason).toBe("first install");
    expect(movement.battery.id).toBe(battery[1]);
    expect(movement.vehicle.id).toBe(singleVehicleId);

    const list = await request(app).get("/batteries").set(auth());
    const row = (list.body.data.batteries as { id: string; activeMovement: any }[]).find(
      (item) => item.id === battery[1]
    );
    expect(row!.activeMovement.vehicle.id).toBe(singleVehicleId);
    expect(row!.activeMovement.slot).toBe(1);

    const detail = await request(app)
      .get(`/vehicles/${singleVehicleId}`)
      .set(auth());
    expect(detail.status, detail.text).toBe(200);
    expect(detail.body.data.vehicle.batteryNumber).toBeUndefined();
    expect(detail.body.data.vehicle.activeBatteries).toHaveLength(1);
    expect(detail.body.data.vehicle.activeBatteries[0].slot).toBe(1);
    expect(detail.body.data.vehicle.activeBatteries[0].battery.id).toBe(battery[1]);
  });

  it("rejects installing a battery that is already installed", async () => {
    const res = await install(battery[1], doubleVehicleId, 1);
    expect(res.status, res.text).toBe(409);
  });

  it("installs batteries in both slots of a double-battery vehicle", async () => {
    const first = await install(battery[2], doubleVehicleId, 1, { reason: "initial" });
    expect(first.status, first.text).toBe(201);
    const second = await install(battery[3], doubleVehicleId, 2);
    expect(second.status, second.text).toBe(201);
    expect(second.body.data.movement.slot).toBe(2);
  });

  it("rejects occupied slots, invalid slots, and wrong vehicle state", async () => {
    const occupied = await install(battery[4], singleVehicleId, 1);
    expect(occupied.status, occupied.text).toBe(409);

    const doubledOnDouble = await install(battery[4], doubleVehicleId, 1);
    expect(doubledOnDouble.status, doubledOnDouble.text).toBe(409);

    const singleSlotTwo = await install(battery[4], singleVehicleId, 2);
    expect(singleSlotTwo.status, singleSlotTwo.text).toBe(409);
    expect(singleSlotTwo.body.message).toContain("not valid");

    const inactiveVehicle = await install(battery[4], inactiveVehicleId, 1);
    expect(inactiveVehicle.status, inactiveVehicle.text).toBe(409);

    const missingVehicle = await install(battery[4], MISSING_ID, 1);
    expect(missingVehicle.status, missingVehicle.text).toBe(404);

    const missingBattery = await install(MISSING_ID, singleVehicleId, 1);
    expect(missingBattery.status, missingBattery.text).toBe(404);

    const withStartDate = await install(battery[4], inactiveVehicleId, 1, {
      startDate: new Date().toISOString(),
    });
    expect(withStartDate.status, withStartDate.text).toBe(400);
  });

  it("blocks changing battery type while an incompatible slot is installed", async () => {
    const res = await request(app)
      .patch(`/vehicles/${doubleVehicleId}`)
      .set(auth())
      .send({ batteryType: "SINGLE_BATTERY" });
    expect(res.status, res.text).toBe(409);
  });

  it("blocks deleting a vehicle with an installed battery", async () => {
    const res = await request(app)
      .delete(`/vehicles/${doubleVehicleId}`)
      .set(auth());
    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("battery installed");
  });

  it("updates battery metadata and allows deactivating an installed battery", async () => {
    const rename = await request(app)
      .patch(`/batteries/${battery[1]}`)
      .set(auth())
      .send({ batteryNumber: "NOPE" });
    expect(rename.status, rename.text).toBe(400);

    const deactivate = await request(app)
      .patch(`/batteries/${battery[1]}`)
      .set(auth())
      .send({ isActive: false, brand: "BrandX", modelNumber: "ModelY" });
    expect(deactivate.status, deactivate.text).toBe(200);
    expect(deactivate.body.data.battery.isActive).toBe(false);
    expect(deactivate.body.data.battery.brand).toBe("BrandX");

    const list = await request(app).get("/batteries").set(auth());
    const row = (list.body.data.batteries as { id: string; isActive: boolean; activeMovement: any }[]).find(
      (item) => item.id === battery[1]
    );
    expect(row!.isActive).toBe(false);
    expect(row!.activeMovement.vehicle.id).toBe(singleVehicleId);

    const deactivateUnused = await request(app)
      .patch(`/batteries/${battery[5]}`)
      .set(auth())
      .send({ isActive: false });
    expect(deactivateUnused.status, deactivateUnused.text).toBe(200);

    const inactive = await install(battery[5], inactiveVehicleId, 1);
    expect(inactive.status, inactive.text).toBe(409);
    expect(inactive.body.message).toContain("inactive");
  });

  it("removes batteries, keeps history, and rejects double removal", async () => {
    const history = await request(app)
      .get(`/batteries/${battery[1]}/movements`)
      .set(auth());
    expect(history.status, history.text).toBe(200);
    const firstMovementId = history.body.data.movements[0].id as string;
    expect(history.body.data.movements).toHaveLength(1);

    const removed = await request(app)
      .post(`/battery-movements/${firstMovementId}/remove`)
      .set(auth());
    expect(removed.status, removed.text).toBe(200);
    expect(removed.body.data.movement.status).toBe("COMPLETED");
    expect(removed.body.data.movement.endDate).toBeTruthy();
    expect(removed.body.data.movement.removedById).toBeTruthy();
    expect(removed.body.data.movement.reason).toBe("first install");

    const again = await request(app)
      .post(`/battery-movements/${firstMovementId}/remove`)
      .set(auth())
      .send({});
    expect(again.status, again.text).toBe(409);

    const secondHistory = await request(app)
      .get(`/batteries/${battery[2]}/movements`)
      .set(auth());
    const secondMovementId = secondHistory.body.data.movements[0].id as string;
    const removedWithReason = await request(app)
      .post(`/battery-movements/${secondMovementId}/remove`)
      .set(auth())
      .send({ reason: "swapped" });
    expect(removedWithReason.status, removedWithReason.text).toBe(200);
    expect(removedWithReason.body.data.movement.reason).toBe("swapped");

    const vehicle = await request(app)
      .get(`/vehicles/${singleVehicleId}`)
      .set(auth());
    expect(vehicle.body.data.vehicle.activeBatteries).toHaveLength(0);
  });

  it("blocks reinstalling an inactive battery until reactivated", async () => {
    const inactive = await install(battery[1], doubleVehicleId, 1);
    expect(inactive.status, inactive.text).toBe(409);
    expect(inactive.body.message).toContain("inactive");

    const reactivate = await request(app)
      .patch(`/batteries/${battery[1]}`)
      .set(auth())
      .send({ isActive: true });
    expect(reactivate.status, reactivate.text).toBe(200);

    const reinstalled = await install(battery[1], doubleVehicleId, 1);
    expect(reinstalled.status, reinstalled.text).toBe(201);
    expect(reinstalled.body.data.movement.battery.id).toBe(battery[1]);

    const history = await request(app)
      .get(`/batteries/${battery[1]}/movements`)
      .set(auth());
    expect(history.status, history.text).toBe(200);
    expect(history.body.data.movements).toHaveLength(2);
    expect(history.body.data.movements[0].status).toBe("ACTIVE");
    expect(history.body.data.movements[0].vehicle.id).toBe(doubleVehicleId);
    expect(history.body.data.movements[1].status).toBe("COMPLETED");
    expect(history.body.data.movements[1].vehicle.id).toBe(singleVehicleId);
  });
});
