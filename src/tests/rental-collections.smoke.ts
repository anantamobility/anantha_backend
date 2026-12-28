// End-to-end smoke test for rental dues + collections over HTTP.
// Runs against the local DB from .env; creates a rental, exercises every
// route, then deletes what it created.
//
//   npm run test:smoke
//
// Needs: migrations applied and seeded (npm run seed). Uses an ACTIVE B2B
// AML-managed rider, an active hub, and one IDLE vehicle. Nothing else may
// hold the vehicle while it runs.
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../app.js";
import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";

const PHONE = process.env.PHONE ?? "1234567890";
const PASSWORD = process.env.PASSWORD ?? "supersecret123";

let token = "";
let rider: { id: string; clientId: string | null };
let originalRiderDeposit = new Prisma.Decimal(0);
let hubId = "";
let secondHubId = "";
let vehicleId = "";
let originalVehicleBaseLocationId: string | null = null;
let tempVehicleIds: string[] = [];
let tempBatteryIds: string[] = [];
let mainBatteryId = "";
let rentalId = "";
let rateCardId = "";
let dueId = "";
let weekTwoStart = "";
let supervisorToken = "";
let tempSupervisorId = "";
const approvalIds: string[] = [];
const approvalRentalIds: string[] = [];
const extraRentalIds: string[] = [];

const dateOnly = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const money = (value: unknown) => Number(value).toFixed(2);

beforeAll(async () => {
  const login = await request(app)
    .post("/auth/login")
    .send({ phone: PHONE, password: PASSWORD });
  expect(login.status, login.text).toBe(200);
  token = login.body.accessToken;

  const found = await prisma.rider.findFirst({
    where: {
      user: { status: "ACTIVE" },
      rentalType: "B2B",
      b2bRiderMgmt: "AML_MANAGED",
      deletedAt: null,
    },
    select: { id: true, clientId: true, securityDepositAmount: true },
  });
  expect(found, "no ACTIVE B2B AML_MANAGED rider in the DB").toBeTruthy();
  expect(found!.clientId, "B2B AML_MANAGED rider has no client").toBeTruthy();
  rider = found!;
  // Rental create copies the rider's security deposit; park a known value
  // here and restore it in afterAll.
  originalRiderDeposit = found!.securityDepositAmount;
  await prisma.rider.update({
    where: { id: rider.id },
    data: { securityDepositAmount: "5000" },
  });

  const hub = await prisma.hub.findFirst({
    where: { isActive: true },
    select: { id: true },
  });
  expect(hub, "no active hub in the DB").toBeTruthy();
  hubId = hub!.id;

  const secondHub = await prisma.hub.create({
    data: {
      hubCode: `SMK-${Date.now()}`,
      name: `Smoke second hub ${Date.now()}`,
      city: "guntur",
      state: "Andhra Pradesh",
    },
    select: { id: true },
  });
  secondHubId = secondHub.id;

  const vehicle = await prisma.vehicle.findFirst({
    where: {
      status: "IDLE",
      isActive: true,
      deletedAt: null,
      baseLocationId: hubId,
    },
    select: { id: true, baseLocationId: true },
  });
  expect(vehicle, "no IDLE vehicle at the active hub").toBeTruthy();
  vehicleId = vehicle!.id;
  originalVehicleBaseLocationId = vehicle!.baseLocationId;

  const rateCard = await request(app)
    .post("/ratecards")
    .set("authorization", `Bearer ${token}`)
    .send({
      name: "Smoke weekly",
      batteryType: "SINGLE_BATTERY",
      rentalType: "B2B",
      collectionPeriod: "WEEKLY",
      dailyRate: "200",
      weeklyRate: "1200",
    });
  expect(rateCard.status, rateCard.text).toBe(201);
  rateCardId = rateCard.body.data.rateCard.id;

  const adminUser = await prisma.user.findUnique({
    where: { phoneNumber: PHONE },
    select: { passwordHash: true },
  });
  const supervisorRole = await prisma.role.findUnique({
    where: { name: "SUPERVISOR" },
    select: { id: true },
  });
  expect(adminUser, "seeded admin user missing").toBeTruthy();
  expect(supervisorRole, "SUPERVISOR role missing; run npm run seed").toBeTruthy();
  const supervisorPhone = `8${Date.now().toString().slice(-9)}`;
  const supervisor = await prisma.user.create({
    data: {
      phoneNumber: supervisorPhone,
      passwordHash: adminUser!.passwordHash,
      status: "ACTIVE",
      roleId: supervisorRole!.id,
    },
    select: { id: true },
  });
  tempSupervisorId = supervisor.id;
  const supervisorLogin = await request(app)
    .post("/auth/login")
    .send({ phone: supervisorPhone, password: PASSWORD });
  expect(supervisorLogin.status, supervisorLogin.text).toBe(200);
  supervisorToken = supervisorLogin.body.accessToken;
});

afterAll(async () => {
  const allRentalIds = [rentalId, ...approvalRentalIds, ...extraRentalIds].filter(Boolean);
  if (allRentalIds.length > 0 || approvalIds.length > 0 || tempSupervisorId) {
    await prisma.$transaction(async (tx) => {
      if (approvalIds.length > 0) {
        await tx.auditLog.deleteMany({
          where: { resource: "ApprovalRequest", resourceId: { in: approvalIds } },
        });
        await tx.approvalRequest.deleteMany({
          where: { id: { in: approvalIds } },
        });
      }

      const statements = await tx.riderPayStatement.findMany({
        where: { rentalId: { in: allRentalIds } },
        select: { id: true },
      });
      const statementIds = statements.map((statement) => statement.id);
      if (statementIds.length > 0) {
        await tx.riderPayStatementLine.deleteMany({
          where: { payStatementId: { in: statementIds } },
        });
        await tx.auditLog.deleteMany({
          where: {
            resource: "RiderPayStatement",
            resourceId: { in: statementIds },
          },
        });
      }

      const dues = await tx.rentalDue.findMany({
        where: { rentalId: { in: allRentalIds } },
        select: { id: true },
      });
      const dueIds = dues.map((due) => due.id);
      const collections = await tx.collection.findMany({
        where: { rentalDueId: { in: dueIds } },
        select: { id: true },
      });
      const collectionIds = collections.map((collection) => collection.id);

      await tx.collection.deleteMany({ where: { id: { in: collectionIds } } });
      await tx.auditLog.deleteMany({
        where: { resource: "Collection", resourceId: { in: collectionIds } },
      });
      await tx.ledgerEntry.deleteMany({
        where: { rentalId: { in: allRentalIds } },
      });
      await tx.rentalDue.deleteMany({
        where: { rentalId: { in: allRentalIds } },
      });

      const deposits = await tx.deposit.findMany({
        where: { rentalId: { in: allRentalIds } },
        select: { id: true },
      });
      const depositIds = deposits.map((deposit) => deposit.id);
      const depositEntries = await tx.depositLedger.findMany({
        where: { depositId: { in: depositIds } },
        select: { collectionId: true },
      });
      const depositCollectionIds = depositEntries
        .map((entry) => entry.collectionId)
        .filter((id): id is string => Boolean(id));
      await tx.depositLedger.deleteMany({
        where: { depositId: { in: depositIds } },
      });
      await tx.collection.deleteMany({
        where: { id: { in: depositCollectionIds } },
      });
      await tx.auditLog.deleteMany({
        where: {
          resource: "Collection",
          resourceId: { in: depositCollectionIds },
        },
      });
      await tx.auditLog.deleteMany({
        where: { resource: "Deposit", resourceId: { in: depositIds } },
      });
      await tx.deposit.deleteMany({ where: { id: { in: depositIds } } });

      if (statementIds.length > 0) {
        await tx.ledgerEntry.deleteMany({
          where: { payStatementId: { in: statementIds } },
        });
        await tx.riderPayStatement.deleteMany({
          where: { id: { in: statementIds } },
        });
      }

      const deployments = await tx.vehicleDeployment.findMany({
        where: { rentalId: { in: allRentalIds } },
        select: { id: true, vehicleId: true },
      });
      await tx.vehicleDeployment.deleteMany({
        where: { rentalId: { in: allRentalIds } },
      });
      await tx.auditLog.deleteMany({
        where: {
          resource: "VehicleDeployment",
          resourceId: { in: deployments.map((d) => d.id) },
        },
      });
      for (const id of new Set(deployments.map((d) => d.vehicleId))) {
        const stillDeployed = await tx.vehicleDeployment.count({
          where: { vehicleId: id, status: "ACTIVE" },
        });
        if (stillDeployed === 0) {
          await tx.vehicle.update({ where: { id }, data: { status: "IDLE" } });
        }
      }

      await tx.auditLog.deleteMany({
        where: { resource: "RentalDue", resourceId: { in: allRentalIds } },
      });
      await tx.auditLog.deleteMany({
        where: { resource: "Rental", resourceId: { in: allRentalIds } },
      });
      await tx.rental.deleteMany({
        where: { id: { in: allRentalIds } },
      });

      if (tempSupervisorId) {
        await tx.auditLog.deleteMany({
          where: { userId: tempSupervisorId },
        });
        await tx.user.delete({ where: { id: tempSupervisorId } });
      }
    });
  }
  if (rateCardId) {
    await prisma.auditLog.deleteMany({
      where: { resource: "RateCard", resourceId: rateCardId },
    });
    await prisma.rateCard.delete({ where: { id: rateCardId } });
  }
  if (vehicleId) {
    await prisma.vehicle.update({
      where: { id: vehicleId },
      data: { baseLocationId: originalVehicleBaseLocationId },
    });
  }
  if (secondHubId) {
    await prisma.hub.deleteMany({ where: { id: secondHubId } });
  }
  if (tempBatteryIds.length > 0) {
    const movements = await prisma.batteryMovement.findMany({
      where: { batteryId: { in: tempBatteryIds } },
      select: { id: true },
    });
    const movementIds = movements.map((movement) => movement.id);
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { resource: "BatteryMovement", resourceId: { in: movementIds } },
          { resource: "Battery", resourceId: { in: tempBatteryIds } },
        ],
      },
    });
    await prisma.batteryMovement.deleteMany({ where: { id: { in: movementIds } } });
    await prisma.battery.deleteMany({ where: { id: { in: tempBatteryIds } } });
  }
  if (tempVehicleIds.length > 0) {
    await prisma.auditLog.deleteMany({
      where: { resource: "Vehicle", resourceId: { in: tempVehicleIds } },
    });
    await prisma.vehicle.deleteMany({ where: { id: { in: tempVehicleIds } } });
  }
  if (rider) {
    await prisma.rider.update({
      where: { id: rider.id },
      data: { securityDepositAmount: originalRiderDeposit },
    });
  }
  await prisma.$disconnect();
});

describe("rental dues + collections", () => {
  it("creates unassigned vehicles and rejects hub fields on create", async () => {
    const suffix = Date.now().toString(36).slice(-6).toUpperCase();
    const vehicles = [
      { registrationNumber: `SMKA${suffix}`, batteryType: "SINGLE_BATTERY" },
      { registrationNumber: `SMKB${suffix}`, batteryType: "DOUBLE_BATTERY" },
    ];

    for (const vehicle of vehicles) {
      const res = await request(app)
        .post("/vehicles")
        .set("authorization", `Bearer ${token}`)
        .send({
          ...vehicle,
          make: "Smoke",
          model: "EV",
        });

      expect(res.status, res.text).toBe(201);
      expect(res.body.data.vehicle.assignedHubId).toBeNull();
      expect(res.body.data.vehicle.baseLocationId).toBeNull();
      tempVehicleIds.push(res.body.data.vehicle.id);
    }

    const rejected = await request(app)
      .post("/vehicles")
      .set("authorization", `Bearer ${token}`)
      .send({
        registrationNumber: `SMKC${suffix}`,
        batteryType: "SINGLE_BATTERY",
        hubId,
      });
    expect(rejected.status, rejected.text).toBe(400);
  });

  it("lists unassigned vehicles and assigns them to a hub in bulk", async () => {
    const listed = await request(app)
      .get("/vehicles?unassigned=true&search=SMK")
      .set("authorization", `Bearer ${token}`);

    expect(listed.status, listed.text).toBe(200);
    const listedIds = (listed.body.data.vehicles as { id: string }[]).map(
      (vehicle) => vehicle.id
    );
    for (const id of tempVehicleIds) expect(listedIds).toContain(id);

    const res = await request(app)
      .post(`/hubs/${hubId}/assign-vehicles`)
      .set("authorization", `Bearer ${token}`)
      .send({ vehicleIds: tempVehicleIds });

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.assignedCount).toBe(tempVehicleIds.length);
    for (const vehicle of res.body.data.vehicles) {
      expect(vehicle.assignedHubId).toBe(hubId);
      expect(vehicle.assignedHub.id).toBe(hubId);
      expect(vehicle.baseLocationId).toBe(hubId);
      expect(vehicle.baseLocation.id).toBe(hubId);
    }
  });

  it("rejects assigning an already assigned vehicle", async () => {
    const res = await request(app)
      .post(`/hubs/${hubId}/assign-vehicles`)
      .set("authorization", `Bearer ${token}`)
      .send({ vehicleIds: tempVehicleIds });

    expect(res.status, res.text).toBe(409);
  });

  it("rejects hub and base location changes through vehicle patch", async () => {
    const res = await request(app)
      .patch(`/vehicles/${tempVehicleIds[0]}`)
      .set("authorization", `Bearer ${token}`)
      .send({ assignedHubId: hubId, baseLocationId: secondHubId });

    expect(res.status, res.text).toBe(400);
  });

  it("serves dashboard and hub report", async () => {
    const dashboard = await request(app)
      .get("/dashboard/vehicles")
      .set("authorization", `Bearer ${token}`);
    expect(dashboard.status, dashboard.text).toBe(200);
    expect(dashboard.body.data).toEqual({
      total: expect.any(Number),
      idle: expect.any(Number),
      deployed: expect.any(Number),
      inService: expect.any(Number),
      damaged: expect.any(Number),
    });

    const report = await request(app)
      .get("/reports/hubs")
      .set("authorization", `Bearer ${token}`);
    expect(report.status, report.text).toBe(200);
    expect(report.body.data.report.name).toBe("hubs");
  });

  it("creates a weekly rental that started 30 days ago", async () => {
    const res = await request(app)
      .post("/rentals")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(-30),
        rateCardId,
        deposit: { amount: "5000", paymentMethod: "CASH" },
      });

    expect(res.status, res.text).toBe(201);
    rentalId = res.body.data.rental.id;
    expect(rentalId).toBeTruthy();
    expect(res.body.data.rental.rateCardId).toBe(rateCardId);
    expect(res.body.data.rental.collectionPeriod).toBe("WEEKLY");
    const deployments = await prisma.vehicleDeployment.count({
      where: { rentalId: res.body.data.rental.id },
    });
    expect(deployments).toBe(0);
  });

  it("locks a ratecard that is used by a rental", async () => {
    const update = await request(app)
      .patch(`/ratecards/${rateCardId}`)
      .set("authorization", `Bearer ${token}`)
      .send({ name: "Smoke weekly v2" });

    expect(update.status, update.text).toBe(409);

    const removed = await request(app)
      .delete(`/ratecards/${rateCardId}`)
      .set("authorization", `Bearer ${token}`);

    expect(removed.status, removed.text).toBe(409);
  });

  it("rejects deploy-out from a hub other than the vehicle base location", async () => {
    const res = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalId, vehicleId, outHubId: secondHubId });

    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("base location");
  });

  it("rejects a client-supplied startDate on deploy-out", async () => {
    const res = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalId,
        vehicleId,
        outHubId: hubId,
        startDate: new Date().toISOString(),
      });

    expect(res.status, res.text).toBe(400);
  });

  it("rejects deploy-out without an installed battery and installs one", async () => {
    const missing = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalId, vehicleId, outHubId: hubId });
    expect(missing.status, missing.text).toBe(409);
    expect(missing.body.message).toContain("battery");

    const created = await request(app)
      .post("/batteries")
      .set("authorization", `Bearer ${token}`)
      .send({ batteryNumber: `SMKBAT-${Date.now()}` });
    expect(created.status, created.text).toBe(201);
    mainBatteryId = created.body.data.battery.id;
    tempBatteryIds.push(mainBatteryId);

    const installed = await request(app)
      .post("/battery-movements/install")
      .set("authorization", `Bearer ${token}`)
      .send({ batteryId: mainBatteryId, vehicleId, slot: 1 });
    expect(installed.status, installed.text).toBe(201);
  });

  it("deploys the vehicle out manually for the rental", async () => {
    const res = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalId,
        vehicleId,
        outHubId: hubId,
        reason: "rider onboarding",
      });

    expect(res.status, res.text).toBe(201);
    expect(res.body.data.deployment.vehicleId).toBe(vehicleId);
    expect(res.body.data.deployment.outHubId).toBe(hubId);
    expect(res.body.data.deployment.status).toBe("ACTIVE");
    expect(res.body.data.deployment.reason).toBe("rider onboarding");

    const vehicle = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: { status: true },
    });
    expect(vehicle).toEqual({ status: "DEPLOYED" });
  });

  it("blocks battery install and remove while vehicle is deployed out", async () => {
    const movement = await prisma.batteryMovement.findFirst({
      where: { batteryId: mainBatteryId, status: "ACTIVE" },
      select: { id: true },
    });
    expect(movement).toBeTruthy();

    const install = await request(app)
      .post("/battery-movements/install")
      .set("authorization", `Bearer ${token}`)
      .send({ batteryId: mainBatteryId, vehicleId, slot: 1 });
    expect(install.status, install.text).toBe(409);
    expect(install.body.message).toContain("deployed in");

    const remove = await request(app)
      .post(`/battery-movements/${movement!.id}/remove`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(remove.status, remove.text).toBe(409);
    expect(remove.body.message).toContain("deployed in");
  });

  it("does not deploy out a vehicle that is already deployed", async () => {
    const res = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalId, vehicleId, outHubId: hubId });

    expect(res.status, res.text).toBe(409);
  });

  it("generates one due holding four weekly periods", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({});

    expect(res.status, res.text).toBe(201);
    expect(res.body.data.generated).toBe(4);
    expect(res.body.data.periods).toHaveLength(4);
    expect(money(res.body.data.rentalDue.amountDue)).toBe("4800.00");
    expect(money(res.body.data.rentalDue.outstandingAmount)).toBe("4800.00");

    for (const period of res.body.data.periods) {
      expect(money(period.amount)).toBe("1200.00");
      expect(money(period.outstanding)).toBe("1200.00");
    }

    // Billed up to the last completed period, not to the click time.
    expect(res.body.data.rentalDue.billedThrough).toBe(
      res.body.data.periods[3].periodEnd
    );

    dueId = res.body.data.rentalDue.id;
    weekTwoStart = res.body.data.periods[1].periodStart;
  });

  it("regenerating is idempotent", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({});

    expect(res.status, res.text).toBe(201);
    expect(res.body.data.generated).toBe(0);
    expect(res.body.data.periods).toHaveLength(4);
    expect(money(res.body.data.rentalDue.amountDue)).toBe("4800.00");
  });

  it("rejects any body key on generate", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({ throughDate: dateOnly(-1) });

    expect(res.status, res.text).toBe(400);
  });

  it("returns the single due with its periods", async () => {
    const res = await request(app)
      .get(`/rentals/${rentalId}/dues`)
      .set("authorization", `Bearer ${token}`);

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rentalDue.id).toBe(dueId);
    expect(money(res.body.data.rentalDue.amountDue)).toBe("4800.00");
    expect(res.body.data.periods).toHaveLength(4);
  });

  it("waives 2 days of week two at the daily rate", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/waiver`)
      .set("authorization", `Bearer ${token}`)
      .send({ periodStart: weekTwoStart, days: 2, reason: "vehicle down" });

    expect(res.status, res.text).toBe(200);
    expect(money(res.body.data.rentalDue.amountDue)).toBe("4400.00");
    expect(money(res.body.data.rentalDue.waiverAmount)).toBe("400.00");
    expect(money(res.body.data.periods[1].grossAmount)).toBe("1200.00");
    expect(money(res.body.data.periods[1].waiverAmount)).toBe("400.00");
    expect(money(res.body.data.periods[1].amount)).toBe("800.00");
    expect(res.body.data.periods[1].waiverDays).toBe(2);
    expect(res.body.data.rentalDue.waivers).toBeUndefined();
  });

  it("rejects more waiver days than the period holds", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/waiver`)
      .set("authorization", `Bearer ${token}`)
      .send({ periodStart: weekTwoStart, days: 8 });

    expect(res.status, res.text).toBe(400);
  });

  it("keeps the waiver after a reload", async () => {
    const res = await request(app)
      .get(`/rentals/${rentalId}/dues`)
      .set("authorization", `Bearer ${token}`);

    expect(res.status, res.text).toBe(200);
    expect(money(res.body.data.rentalDue.amountDue)).toBe("4400.00");
    expect(money(res.body.data.rentalDue.waiverAmount)).toBe("400.00");
    expect(res.body.data.rentalDue.waivers).toBeUndefined();
    expect(res.body.data.periods).toHaveLength(4);
  });

  it("records a partial collection on the rental due", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "500", paymentMethod: "CASH" });

    expect(res.status, res.text).toBe(201);
    expect(money(res.body.data.outstandingBefore)).toBe("4400.00");
    expect(money(res.body.data.outstandingAfter)).toBe("3900.00");
    expect(res.body.data.collection.purpose).toBe("RENT");
    expect(res.body.data.collection.payerType).toBe("CLIENT");
    // The first unpaid period ended weeks ago, so the due reads OVERDUE.
    expect(res.body.data.collection.rentalDue.status).toBe("OVERDUE");
  });

  it("rejects an overpayment", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "3901", paymentMethod: "CASH" });

    expect(res.status, res.text).toBe(409);
  });

  it("settles the due to PAID", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "3900", paymentMethod: "UPI" });

    expect(res.status, res.text).toBe(201);
    expect(money(res.body.data.outstandingAfter)).toBe("0.00");
    expect(res.body.data.collection.rentalDue.status).toBe("PAID");
  });

  it("lists both collections for the rental", async () => {
    const res = await request(app)
      .get(`/collections?rentalId=${rentalId}`)
      .set("authorization", `Bearer ${token}`);

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.pagination.total).toBe(2);
  });

  it("rejects a caller-supplied close date", async () => {
    const res = await request(app)
      .patch(`/rentals/${rentalId}/close`)
      .set("authorization", `Bearer ${token}`)
      .send({ endDate: dateOnly(-1) });

    expect(res.status, res.text).toBe(400);
  });

  it("rejects a caller-supplied vehicle return status", async () => {
    const deployment = await prisma.vehicleDeployment.findFirst({
      where: { rentalId, status: "ACTIVE" },
      select: { id: true },
    });
    expect(deployment, "rental has no active deployment").toBeTruthy();

    const res = await request(app)
      .post(`/deployments/${deployment!.id}/deploy-in`)
      .set("authorization", `Bearer ${token}`)
      .send({ inHubId: hubId, vehicleReturnStatus: "IDLE" });

    expect(res.status, res.text).toBe(400);
  });

  it("records a deposit refund with a retained deduction", async () => {
    const received = await request(app)
      .get(`/rentals/${rentalId}/deposit`)
      .set("authorization", `Bearer ${token}`);

    expect(received.status, received.text).toBe(200);
    expect(received.body.data.deposit.status).toBe("RECEIVED");
    expect(received.body.data.deposit.rentalId).toBe(rentalId);
    expect(received.body.data.deposit.riderId).toBeUndefined();
    expect(money(received.body.data.balance)).toBe("5000.00");
    expect(money(received.body.data.refundable)).toBe("2000.00");
    expect(money(received.body.data.nonRefundable)).toBe("3000.00");

    const overReceived = await request(app)
      .post(`/rentals/${rentalId}/deposit/receive`)
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-deposit-over-receive-${rentalId}`)
      .send({ amount: "1", paymentMethod: "CASH" });
    expect(overReceived.status, overReceived.text).toBe(409);

    const fixedDepositEdit = await request(app)
      .patch(`/riders/${rider.id}`)
      .set("authorization", `Bearer ${token}`)
      .send({ securityDepositAmount: "2500" });
    expect(fixedDepositEdit.status, fixedDepositEdit.text).toBe(400);

    const blockedClose = await request(app)
      .patch(`/rentals/${rentalId}/close`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(blockedClose.status, blockedClose.text).toBe(409);
    expect(blockedClose.body.message).toContain(
      "Refund the security deposit"
    );

    const refunded = await request(app)
      .post(`/rentals/${rentalId}/deposit/refund`)
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-deposit-refund-${rentalId}`)
      .send({
        amount: "1500",
        deduction: { amount: "500", reason: "vehicle damage" },
      });

    expect(refunded.status, refunded.text).toBe(201);
    expect(money(refunded.body.data.balance)).toBe("3000.00");
    expect(money(refunded.body.data.refundable)).toBe("0.00");
    expect(money(refunded.body.data.nonRefundable)).toBe("3000.00");
    expect(money(refunded.body.data.deduction.amount)).toBe("500.00");
    expect(refunded.body.data.transaction.type).toBe("REFUND");
    expect(refunded.body.data.deposit.status).toBe("REFUNDED");

    const ledger = await request(app)
      .get(`/deposits/${refunded.body.data.deposit.id}/ledger`)
      .set("authorization", `Bearer ${token}`);

    expect(ledger.status, ledger.text).toBe(200);
    expect(money(ledger.body.data.balance)).toBe("3000.00");
    expect(money(ledger.body.data.refundable)).toBe("0.00");
    expect(money(ledger.body.data.nonRefundable)).toBe("3000.00");
    const types = (ledger.body.data.transactions as { type: string }[]).map(
      (transaction) => transaction.type
    );
    expect(types.filter((type) => type === "REFUND")).toHaveLength(1);
    expect(types.filter((type) => type === "DEDUCTION")).toHaveLength(1);
  });

  it("closes at the current moment and bills the partial days", async () => {
    const deployment = await prisma.vehicleDeployment.findFirst({
      where: { rentalId, status: "ACTIVE" },
      select: { id: true },
    });
    expect(deployment, "rental has no active deployment").toBeTruthy();

    const returned = await request(app)
      .post(`/deployments/${deployment!.id}/deploy-in`)
      .set("authorization", `Bearer ${token}`)
      .send({ inHubId: secondHubId, reason: "hub transfer" });
    expect(returned.status, returned.text).toBe(200);
    expect(returned.body.data.deployment.reason).toBe("hub transfer");

    const moved = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: { assignedHubId: true, baseLocationId: true },
    });
    expect(moved).toEqual({
      assignedHubId: hubId,
      baseLocationId: secondHubId,
    });

    const activeBattery = await prisma.batteryMovement.findFirst({
      where: { batteryId: mainBatteryId, status: "ACTIVE" },
      select: { id: true },
    });
    expect(activeBattery, "battery was not installed").toBeTruthy();

    const removedBattery = await request(app)
      .post(`/battery-movements/${activeBattery!.id}/remove`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(removedBattery.status, removedBattery.text).toBe(200);

    const res = await request(app)
      .patch(`/rentals/${rentalId}/close`)
      .set("authorization", `Bearer ${token}`)
      .send({});

    expect(res.status, res.text).toBe(200);
    expect(money(res.body.data.rental.finalDepositBalance)).toBe("3000.00");

    const rental = await prisma.rental.findUnique({
      where: { id: rentalId },
      select: { startDate: true },
    });
    const due = await prisma.rentalDue.findUnique({
      where: { rentalId },
      select: { billedThrough: true, amountDue: true, status: true },
    });
    expect(rental && due).toBeTruthy();

    const partialDays = Math.ceil(
      (due!.billedThrough.getTime() -
        (rental!.startDate.getTime() + 28 * 86_400_000)) /
        86_400_000
    );
    expect(partialDays).toBeGreaterThan(0);

    const expectedTotal = (4400 + 200 * partialDays).toFixed(2);
    expect(money(due!.amountDue)).toBe(expectedTotal);
    expect(money(res.body.data.rental.finalOutstandingAmount)).toBe(
      (200 * partialDays).toFixed(2)
    );
    // Earlier weeks are settled; the close bill is the only open amount.
    expect(due!.status).toBe("PARTIALLY_PAID");
  });

  it("writes one ledger row per billed period and collection", async () => {
    const rentCharged = await prisma.ledgerEntry.count({
      where: { rentalId, entryType: "RENT_CHARGED" },
    });
    const collections = await prisma.ledgerEntry.count({
      where: { rentalId, entryType: "COLLECTION_RECEIVED" },
    });

    // 4 weekly periods plus the partial billed at close.
    expect(rentCharged).toBe(5);
    expect(collections).toBe(2);
  });

  it("deducts rent manually on a pay statement", async () => {
    const dueBefore = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { amountCollected: true, outstandingAmount: true },
    });
    const collectionsBefore = await prisma.collection.count({
      where: { rentalDueId: dueId },
    });

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-rent-${rentalId}`)
      .send({
        riderId: rider.id,
        rentalId,
        periodStart: dateOnly(-7),
        grossCredits: "1000",
        manualDeductions: [
          {
            lineType: "RENT_DEDUCTION",
            amount: "100",
            description: "Manual rent deduction",
          },
        ],
      });

    expect(res.status, res.text).toBe(201);
    const statement = res.body.data.payStatement;
    expect(statement.status).toBe("PAYABLE");
    expect(money(statement.totalDeductions)).toBe("100.00");
    expect(money(statement.netPayable)).toBe("900.00");
    expect(statement.calculationSnapshot.rentDeduction).toBe("100");
    expect(statement.calculationSnapshot.manualDeductionTotal).toBe("100");
    const rentLines = (statement.lines as { lineType: string; amount: unknown }[])
      .filter((line) => line.lineType === "RENT_DEDUCTION");
    expect(rentLines).toHaveLength(1);
    expect(money(rentLines[0].amount)).toBe("100.00");

    const dueAfter = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { amountCollected: true, outstandingAmount: true },
    });
    expect(money(dueAfter.amountCollected)).toBe(
      (Number(dueBefore.amountCollected) + 100).toFixed(2)
    );
    expect(money(dueAfter.outstandingAmount)).toBe(
      (Number(dueBefore.outstandingAmount) - 100).toFixed(2)
    );
    expect(
      await prisma.collection.count({ where: { rentalDueId: dueId } })
    ).toBe(collectionsBefore + 1);
  });

  it("rejects a manual rent deduction above the open due", async () => {
    const dueBefore = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { outstandingAmount: true },
    });
    const statementsBefore = await prisma.riderPayStatement.count({
      where: { rentalId },
    });

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-over-${rentalId}`)
      .send({
        riderId: rider.id,
        rentalId,
        periodStart: dateOnly(-14),
        grossCredits: "100000",
        manualDeductions: [
          {
            lineType: "RENT_DEDUCTION",
            amount: dueBefore.outstandingAmount.add(1).toString(),
            description: "Too much rent",
          },
        ],
      });

    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("exceeds the outstanding");
    expect(
      await prisma.riderPayStatement.count({ where: { rentalId } })
    ).toBe(statementsBefore);
    const dueAfter = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { outstandingAmount: true },
    });
    expect(money(dueAfter.outstandingAmount)).toBe(
      money(dueBefore.outstandingAmount)
    );
  });

  it("does not auto-deduct rent without a rent line", async () => {
    const dueBefore = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { amountCollected: true, outstandingAmount: true },
    });

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-no-rent-${rentalId}`)
      .send({
        riderId: rider.id,
        rentalId,
        periodStart: dateOnly(-14),
        grossCredits: "500",
      });

    expect(res.status, res.text).toBe(201);
    const statement = res.body.data.payStatement;
    expect(statement.status).toBe("PAYABLE");
    expect(money(statement.totalDeductions)).toBe("0.00");
    expect(money(statement.netPayable)).toBe("500.00");
    expect(statement.lines).toHaveLength(1);
    expect(statement.lines[0].lineType).toBe("DELIVERY_PAY");

    const dueAfter = await prisma.rentalDue.findUniqueOrThrow({
      where: { rentalId },
      select: { amountCollected: true, outstandingAmount: true },
    });
    expect(money(dueAfter.outstandingAmount)).toBe(
      money(dueBefore.outstandingAmount)
    );
  });

  it("rejects a pay statement for a B2C rental", async () => {
    const b2cRider = await prisma.rider.findUniqueOrThrow({
      where: { riderCode: "R-TEST-B2C" },
      select: { id: true },
    });
    const b2cRateCard = await prisma.rateCard.findUniqueOrThrow({
      where: { code: "RC-TEST-B2C" },
      select: { id: true },
    });

    const created = await request(app)
      .post("/rentals")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2C",
        b2cMode: "INDIVIDUAL_RIDER",
        riderId: b2cRider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId: b2cRateCard.id,
        deposit: { amount: "5000", paymentMethod: "CASH" },
      });
    expect(created.status, created.text).toBe(201);
    const b2cRentalId = created.body.data.rental.id as string;
    extraRentalIds.push(b2cRentalId);

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-b2c-${b2cRentalId}`)
      .send({
        riderId: b2cRider.id,
        rentalId: b2cRentalId,
        periodStart: dateOnly(-7),
        grossCredits: "1000",
      });

    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("B2B AML-managed");
  });

  it("rejects a deposit shortfall on direct rental create", async () => {
    const res = await request(app)
      .post("/rentals")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "1000", paymentMethod: "CASH" },
      });

    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("shortfall requires approval");
  });

  it("rejects a shortfall approval request when the full deposit is covered", async () => {
    const res = await request(app)
      .post("/approvals/rental-deposit-shortfall")
      .set("authorization", `Bearer ${supervisorToken}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "5000", paymentMethod: "CASH" },
      });

    expect(res.status, res.text).toBe(400);
    expect(res.body.message).toContain("create the rental directly");
  });

  it("creates a pending shortfall approval without creating a rental", async () => {
    const before = await prisma.rental.count();
    const res = await request(app)
      .post("/approvals/rental-deposit-shortfall")
      .set("authorization", `Bearer ${supervisorToken}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "1000", paymentMethod: "CASH" },
        reason: "Rider paid partial deposit",
      });

    expect(res.status, res.text).toBe(201);
    const approval = res.body.data.approval;
    approvalIds.push(approval.id);
    expect(approval.status).toBe("PENDING");
    expect(approval.type).toBe("RENTAL_DEPOSIT_SHORTFALL");
    expect(approval.rentalId).toBeNull();
    expect(approval.payload.deposit.amount).toBe("1000");
    expect(await prisma.rental.count()).toBe(before);

    const forbiddenList = await request(app)
      .get("/approvals?status=PENDING")
      .set("authorization", `Bearer ${supervisorToken}`);
    expect(forbiddenList.status, forbiddenList.text).toBe(403);

    const forbiddenGet = await request(app)
      .get(`/approvals/${approval.id}`)
      .set("authorization", `Bearer ${supervisorToken}`);
    expect(forbiddenGet.status, forbiddenGet.text).toBe(403);

    const listed = await request(app)
      .get("/approvals?status=PENDING")
      .set("authorization", `Bearer ${token}`);
    expect(listed.status, listed.text).toBe(200);
    expect(
      (listed.body.data.approvals as { id: string }[]).map((row) => row.id)
    ).toContain(approval.id);

    const forbidden = await request(app)
      .post(`/approvals/${approval.id}/approve`)
      .set("authorization", `Bearer ${supervisorToken}`)
      .send({});
    expect(forbidden.status, forbidden.text).toBe(403);
  });

  it("approves a shortfall request and creates rental with partial deposit", async () => {
    const approvalId = approvalIds[0];
    const res = await request(app)
      .post(`/approvals/${approvalId}/approve`)
      .set("authorization", `Bearer ${token}`)
      .send({ note: "Approved partial deposit" });

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.approval.status).toBe("APPROVED");
    expect(res.body.data.approval.decidedById).toBeTruthy();
    const rental = res.body.data.rental;
    approvalRentalIds.push(rental.id);
    expect(res.body.data.approval.rentalId).toBe(rental.id);
    expect(rental.status).toBe("ACTIVE");
    expect(Number(rental.securityDepositRequired)).toBe(5000);
    expect(money(res.body.data.deposit.balance)).toBe("1000.00");
    expect(money(res.body.data.deposit.refundable)).toBe("0.00");
    expect(money(res.body.data.deposit.nonRefundable)).toBe("1000.00");
    expect(res.body.data.deposit.deposit.rentalId).toBe(rental.id);

    const beforeDeploy = await prisma.vehicleDeployment.count({
      where: { rentalId: rental.id },
    });
    expect(beforeDeploy).toBe(0);

    const missingBattery = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalId: rental.id,
        vehicleId: tempVehicleIds[1],
        outHubId: hubId,
      });
    expect(missingBattery.status, missingBattery.text).toBe(409);
    expect(missingBattery.body.message).toContain("batteries");

    for (const slot of [1, 2]) {
      const created = await request(app)
        .post("/batteries")
        .set("authorization", `Bearer ${token}`)
        .send({ batteryNumber: `SMKD-${slot}-${Date.now()}` });
      expect(created.status, created.text).toBe(201);
      const batteryId = created.body.data.battery.id;
      tempBatteryIds.push(batteryId);

      const installed = await request(app)
        .post("/battery-movements/install")
        .set("authorization", `Bearer ${token}`)
        .send({ batteryId, vehicleId: tempVehicleIds[1], slot });
      expect(installed.status, installed.text).toBe(201);
    }

    const deployed = await request(app)
      .post("/deployments/deploy-out")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalId: rental.id,
        vehicleId: tempVehicleIds[1],
        outHubId: hubId,
      });
    expect(deployed.status, deployed.text).toBe(201);
    const deployment = await prisma.vehicleDeployment.findFirst({
      where: { rentalId: rental.id, status: "ACTIVE" },
      select: { vehicleId: true },
    });
    expect(deployment).toEqual({ vehicleId: tempVehicleIds[1] });

    const again = await request(app)
      .post(`/approvals/${approvalId}/approve`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(again.status, again.text).toBe(409);

    const lateReject = await request(app)
      .post(`/approvals/${approvalId}/reject`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(lateReject.status, lateReject.text).toBe(409);
  });

  it("rejects a pending shortfall request without creating a rental", async () => {
    const created = await request(app)
      .post("/approvals/rental-deposit-shortfall")
      .set("authorization", `Bearer ${supervisorToken}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "500", paymentMethod: "UPI" },
      });
    expect(created.status, created.text).toBe(201);
    const approvalId = created.body.data.approval.id;
    approvalIds.push(approvalId);

    const rentalsBefore = await prisma.rental.count();
    const rejected = await request(app)
      .post(`/approvals/${approvalId}/reject`)
      .set("authorization", `Bearer ${token}`)
      .send({ note: "Cash not received" });
    expect(rejected.status, rejected.text).toBe(200);
    expect(rejected.body.data.approval.status).toBe("REJECTED");
    expect(await prisma.rental.count()).toBe(rentalsBefore);

    const deposit = await request(app)
      .get(`/rentals/${approvalRentalIds[0]}/deposit`)
      .set("authorization", `Bearer ${token}`);
    expect(deposit.status, deposit.text).toBe(200);
    expect(money(deposit.body.data.balance)).toBe("1000.00");
  });

  it("blocks the requester from deciding their own approval request", async () => {
    const created = await request(app)
      .post("/approvals/rental-deposit-shortfall")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "500", paymentMethod: "CASH" },
      });
    expect(created.status, created.text).toBe(201);
    const approvalId = created.body.data.approval.id;
    approvalIds.push(approvalId);

    const approve = await request(app)
      .post(`/approvals/${approvalId}/approve`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(approve.status, approve.text).toBe(403);

    const reject = await request(app)
      .post(`/approvals/${approvalId}/reject`)
      .set("authorization", `Bearer ${token}`)
      .send({});
    expect(reject.status, reject.text).toBe(403);
  });

  it("rejects a deposit deduction from another rental", async () => {
    const rental = approvalRentalIds[0];
    const oldDeposit = await prisma.deposit.findUniqueOrThrow({
      where: { rentalId },
      select: { id: true },
    });

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-wrong-deposit-${rental}`)
      .send({
        riderId: rider.id,
        rentalId: rental,
        periodStart: dateOnly(-7),
        grossCredits: "1000",
        manualDeductions: [
          {
            lineType: "DEPOSIT_DEDUCTION",
            amount: "100",
            description: "Wrong rental deposit",
            depositId: oldDeposit.id,
          },
        ],
      });

    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain("does not belong to this rental");
  });

  it("deducts a deposit top-up from a pay statement for its rental", async () => {
    const rental = approvalRentalIds[0];
    const deposit = await prisma.deposit.findUniqueOrThrow({
      where: { rentalId: rental },
      select: { id: true },
    });

    const res = await request(app)
      .post("/pay-statements/generate")
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-ps-deposit-${rental}`)
      .send({
        riderId: rider.id,
        rentalId: rental,
        periodStart: dateOnly(-7),
        grossCredits: "1000",
        manualDeductions: [
          {
            lineType: "DEPOSIT_DEDUCTION",
            amount: "500",
            description: "Deposit top-up",
            depositId: deposit.id,
          },
        ],
      });

    expect(res.status, res.text).toBe(201);
    expect(money(res.body.data.payStatement.totalDeductions)).toBe("500.00");
    expect(money(res.body.data.payStatement.netPayable)).toBe("500.00");

    const after = await request(app)
      .get(`/rentals/${rental}/deposit`)
      .set("authorization", `Bearer ${token}`);
    expect(after.status, after.text).toBe(200);
    expect(money(after.body.data.balance)).toBe("1500.00");
    expect(money(after.body.data.refundable)).toBe("0.00");
    expect(money(after.body.data.nonRefundable)).toBe("1500.00");
  });

  it("marks PARTIALLY_REFUNDED then REFUNDED as refundable balance is debited", async () => {
    const rental = approvalRentalIds[0];
    const topUp = await request(app)
      .post(`/rentals/${rental}/deposit/receive`)
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-deposit-topup-${rental}`)
      .send({ amount: "3500", paymentMethod: "CASH" });

    expect(topUp.status, topUp.text).toBe(201);
    expect(topUp.body.data.deposit.status).toBe("RECEIVED");
    expect(money(topUp.body.data.balance)).toBe("5000.00");

    const partial = await request(app)
      .post(`/rentals/${rental}/deposit/refund`)
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-deposit-partial-${rental}`)
      .send({ amount: "500" });

    expect(partial.status, partial.text).toBe(201);
    expect(partial.body.data.deposit.status).toBe("PARTIALLY_REFUNDED");
    expect(money(partial.body.data.balance)).toBe("4500.00");
    expect(money(partial.body.data.refundable)).toBe("1500.00");
    expect(money(partial.body.data.nonRefundable)).toBe("3000.00");

    const full = await request(app)
      .post(`/rentals/${rental}/deposit/refund`)
      .set("authorization", `Bearer ${token}`)
      .set("idempotency-key", `smoke-deposit-full-${rental}`)
      .send({ amount: "1500" });

    expect(full.status, full.text).toBe(201);
    expect(full.body.data.deposit.status).toBe("REFUNDED");
    expect(money(full.body.data.balance)).toBe("3000.00");
    expect(money(full.body.data.refundable)).toBe("0.00");
    expect(money(full.body.data.nonRefundable)).toBe("3000.00");
  });

  it("gives a new rental a fresh deposit and keeps the closed rental deposit", async () => {
    const oldDeposit = await prisma.deposit.findUniqueOrThrow({
      where: { rentalId },
      select: { id: true },
    });

    const res = await request(app)
      .post("/rentals")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2B",
        b2bRiderMgmt: "AML_MANAGED",
        clientId: rider.clientId,
        riderId: rider.id,
        hubId,
        startDate: dateOnly(0),
        rateCardId,
        deposit: { amount: "5000", paymentMethod: "CASH" },
      });

    expect(res.status, res.text).toBe(201);
    const newRentalId = res.body.data.rental.id as string;
    extraRentalIds.push(newRentalId);

    const fresh = await request(app)
      .get(`/rentals/${newRentalId}/deposit`)
      .set("authorization", `Bearer ${token}`);
    expect(fresh.status, fresh.text).toBe(200);
    expect(fresh.body.data.deposit.id).not.toBe(oldDeposit.id);
    expect(fresh.body.data.deposit.rentalId).toBe(newRentalId);
    expect(fresh.body.data.deposit.status).toBe("RECEIVED");
    expect(money(fresh.body.data.balance)).toBe("5000.00");
    expect(money(fresh.body.data.refundable)).toBe("2000.00");
    expect(money(fresh.body.data.nonRefundable)).toBe("3000.00");

    const old = await request(app)
      .get(`/rentals/${rentalId}/deposit`)
      .set("authorization", `Bearer ${token}`);
    expect(old.status, old.text).toBe(200);
    expect(old.body.data.deposit.id).toBe(oldDeposit.id);
    expect(old.body.data.deposit.rentalId).toBe(rentalId);
    expect(old.body.data.deposit.status).toBe("REFUNDED");
    expect(money(old.body.data.balance)).toBe("3000.00");

    const removedRoute = await request(app)
      .get(`/riders/${rider.id}/deposit`)
      .set("authorization", `Bearer ${token}`);
    expect(removedRoute.status, removedRoute.text).toBe(404);
  });
});
