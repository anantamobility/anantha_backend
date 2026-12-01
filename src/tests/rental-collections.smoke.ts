// End-to-end smoke test for rental dues + collections over HTTP.
// Runs against the local DB from .env; creates a rental, exercises every
// route, then deletes what it created.
//
//   npm run test:smoke
//
// Needs: migrations applied and seeded (npm run seed). Uses the same fixtures
// as the old curl script: an ACTIVE B2C rider, an active client and hub, and
// one IDLE vehicle. Nothing else may hold the vehicle while it runs.
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../app.js";
import prisma from "../database/prismaClient.js";

const PHONE = process.env.PHONE ?? "1234567890";
const PASSWORD = process.env.PASSWORD ?? "supersecret123";

let token = "";
let rider: { id: string; clientId: string | null; b2cMode: string | null };
let clientId = "";
let hubId = "";
let vehicleId = "";
let rentalId = "";
let dueId = "";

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
    where: { status: "ACTIVE", rentalType: "B2C", deletedAt: null },
    select: { id: true, clientId: true, b2cMode: true },
  });
  expect(found, "no ACTIVE B2C rider in the DB").toBeTruthy();
  rider = found!;

  const riderClient = rider.clientId
    ? await prisma.client.findFirst({
        where: { id: rider.clientId, isActive: true, deletedAt: null },
        select: { id: true },
      })
    : null;
  const anyClient =
    riderClient ??
    (await prisma.client.findFirst({
      where: { isActive: true, deletedAt: null },
      select: { id: true },
    }));
  expect(anyClient, "no active client in the DB").toBeTruthy();
  clientId = anyClient!.id;

  const hub = await prisma.hub.findFirst({
    where: { isActive: true },
    select: { id: true },
  });
  expect(hub, "no active hub in the DB").toBeTruthy();
  hubId = hub!.id;

  const vehicle = await prisma.vehicle.findFirst({
    where: { status: "IDLE", isActive: true, deletedAt: null },
    select: { id: true },
  });
  expect(vehicle, "no IDLE vehicle in the DB").toBeTruthy();
  vehicleId = vehicle!.id;
});

afterAll(async () => {
  if (rentalId) {
    await prisma.$transaction(async (tx) => {
      const dues = await tx.rentalDue.findMany({
        where: { rentalId },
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
      await tx.ledgerEntry.deleteMany({ where: { rentalId } });
      await tx.rentalDue.deleteMany({ where: { rentalId } });

      const deposits = await tx.deposit.findMany({
        where: { rentalId },
        select: { id: true },
      });
      const depositIds = deposits.map((deposit) => deposit.id);
      await tx.depositLedger.deleteMany({
        where: { depositId: { in: depositIds } },
      });
      await tx.deposit.deleteMany({ where: { id: { in: depositIds } } });

      const deployments = await tx.vehicleDeployment.findMany({
        where: { rentalId },
        select: { vehicleId: true },
      });
      await tx.vehicleDeployment.deleteMany({ where: { rentalId } });
      for (const id of new Set(deployments.map((d) => d.vehicleId))) {
        const stillDeployed = await tx.vehicleDeployment.count({
          where: { vehicleId: id, status: "ACTIVE" },
        });
        if (stillDeployed === 0) {
          await tx.vehicle.update({ where: { id }, data: { status: "IDLE" } });
        }
      }

      await tx.auditLog.deleteMany({
        where: { resource: "RentalDue", resourceId: rentalId },
      });
      await tx.auditLog.deleteMany({
        where: { resource: "Rental", resourceId: rentalId },
      });
      await tx.rental.delete({ where: { id: rentalId } });
    });
  }
  await prisma.$disconnect();
});

describe("rental dues + collections", () => {
  it("creates a weekly rental that started 30 days ago", async () => {
    const res = await request(app)
      .post("/rentals")
      .set("authorization", `Bearer ${token}`)
      .send({
        rentalType: "B2C",
        b2cMode: rider.b2cMode,
        clientId,
        riderId: rider.id,
        hubId,
        vehicleId,
        startDate: dateOnly(-30),
        collectionPeriod: "WEEKLY",
        securityDepositAmount: "2000",
        manualPricing: { dailyRate: "200", weeklyRate: "1200" },
      });

    expect(res.status, res.text).toBe(201);
    rentalId = res.body.data.rental.id;
    expect(rentalId).toBeTruthy();
  });

  it("generates exactly 4 completed weekly dues at the weekly rate", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({});

    expect(res.status, res.text).toBe(201);
    expect(res.body.data.generated).toBe(4);
    expect(res.body.data.dues).toHaveLength(4);

    for (const due of res.body.data.dues) {
      expect(money(due.amountDue)).toBe("1200.00");
      expect(money(due.outstandingAmount)).toBe("1200.00");
      expect(due.dueDate).toBe(due.periodEnd);
    }

    dueId = res.body.data.dues[0].id;
  });

  it("regenerating is idempotent", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({});

    expect(res.status, res.text).toBe(201);
    expect(res.body.data.generated).toBe(0);
    expect(res.body.data.dues).toHaveLength(4);
  });

  it("rejects a future throughDate", async () => {
    const res = await request(app)
      .post(`/rentals/${rentalId}/dues/generate`)
      .set("authorization", `Bearer ${token}`)
      .send({ throughDate: dateOnly(1) });

    expect(res.status, res.text).toBe(400);
  });

  it("lists the 4 dues", async () => {
    const res = await request(app)
      .get(`/rentals/${rentalId}/dues`)
      .set("authorization", `Bearer ${token}`);

    expect(res.status, res.text).toBe(200);
    expect(res.body.data.pagination.total).toBe(4);
  });

  it("records a partial collection on an overdue due", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "500", paymentMethod: "CASH" });

    expect(res.status, res.text).toBe(201);
    expect(money(res.body.data.outstandingBefore)).toBe("1200.00");
    expect(money(res.body.data.outstandingAfter)).toBe("700.00");
    expect(res.body.data.collection.purpose).toBe("RENT");
    expect(res.body.data.collection.payerType).toBe("RIDER");
    // Past dueDate wins over partial payment in deriveDueStatus.
    expect(res.body.data.collection.rentalDue.status).toBe("OVERDUE");
  });

  it("rejects an overpayment", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "800", paymentMethod: "CASH" });

    expect(res.status, res.text).toBe(409);
  });

  it("settles the due to PAID", async () => {
    const res = await request(app)
      .post("/collections")
      .set("authorization", `Bearer ${token}`)
      .send({ rentalDueId: dueId, amount: "700", paymentMethod: "UPI" });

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

  it("writes one ledger row per event", async () => {
    const rentCharged = await prisma.ledgerEntry.count({
      where: { rentalId, entryType: "RENT_CHARGED" },
    });
    const collections = await prisma.ledgerEntry.count({
      where: { rentalId, entryType: "COLLECTION_RECEIVED" },
    });

    expect(rentCharged).toBe(4);
    expect(collections).toBe(2);
  });
});
