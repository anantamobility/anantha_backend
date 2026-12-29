// Local test fixtures: one hub, one client, a B2B and a B2C rate card,
// one B2B and one B2C rider, and two vehicles. Required fields only.
//
//   npm run seed:test
//
// Roles must exist first: run `npm run seed`.
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import bcrypt from "bcryptjs";
import envConfig from "../config/env.js";
import prisma from "./prismaClient.js";

function isLocalDatabase(url: string) {
  try {
    const hostname = new URL(url).hostname;
    return ["localhost", "127.0.0.1", "::1"].includes(hostname);
  } catch {
    return false;
  }
}

async function upsertUser(phoneNumber: string, email: string, roleId: string) {
  return prisma.user.upsert({
    where: { phoneNumber },
    update: { status: "ACTIVE", deletedAt: null },
    create: {
      phoneNumber,
      email,
      passwordHash: await bcrypt.hash(phoneNumber, 10),
      status: "ACTIVE",
      roleId,
    },
    select: { id: true },
  });
}

async function main() {
  if (!isLocalDatabase(envConfig.databaseUrl)) {
    throw new Error(
      "seed:test only runs against a local PostgreSQL database (localhost/127.0.0.1)"
    );
  }

  console.log("Starting test seed...");

  const riderRole = await prisma.role.findUnique({ where: { name: "RIDER" } });
  if (!riderRole) {
    throw new Error("RIDER role missing; run `npm run seed` first");
  }

  const hub = await prisma.hub.upsert({
    where: { hubCode: "TST-HUB" },
    update: {},
    create: {
      hubCode: "TST-HUB",
      name: "Test Hub",
      city: "guntur",
      state: "Andhra Pradesh",
    },
    select: { id: true },
  });

  const client = await prisma.client.upsert({
    where: { clientCode: "TST-CLIENT" },
    update: {},
    create: { clientCode: "TST-CLIENT", name: "Test Client" },
    select: { id: true },
  });

  await prisma.rateCard.upsert({
    where: { code: "RC-TEST-B2C" },
    update: { batteryType: "SINGLE_BATTERY" },
    create: {
      code: "RC-TEST-B2C",
      name: "Test B2C weekly",
      batteryType: "SINGLE_BATTERY",
      rentalType: "B2C",
      collectionPeriod: "WEEKLY",
      dailyRate: "250",
      weeklyRate: "1500",
    },
  });

  await prisma.rateCard.upsert({
    where: { code: "RC-TEST-B2B" },
    update: { batteryType: "SINGLE_BATTERY" },
    create: {
      code: "RC-TEST-B2B",
      name: "Test B2B weekly",
      batteryType: "SINGLE_BATTERY",
      rentalType: "B2B",
      collectionPeriod: "WEEKLY",
      dailyRate: "300",
      weeklyRate: "1800",
    },
  });

  const b2cUser = await upsertUser(
    "9000000101",
    "rider.b2c.test@example.com",
    riderRole.id
  );
  await prisma.rider.upsert({
    where: { riderCode: "R-TEST-B2C" },
    update: {
      userId: b2cUser.id,
      hubId: hub.id,
      rentalType: "B2C",
      b2cMode: "INDIVIDUAL_RIDER",
      b2bRiderMgmt: null,
      clientId: null,
      securityDepositAmount: "5000",
      deletedAt: null,
    },
    create: {
      riderCode: "R-TEST-B2C",
      fullName: "Test B2C Rider",
      userId: b2cUser.id,
      rentalType: "B2C",
      b2cMode: "INDIVIDUAL_RIDER",
      hubId: hub.id,
      securityDepositAmount: "5000",
      onboardedAt: new Date(),
    },
  });

  const b2bUser = await upsertUser(
    "9000000102",
    "rider.b2b.test@example.com",
    riderRole.id
  );
  await prisma.rider.upsert({
    where: { riderCode: "R-TEST-B2B" },
    update: {
      userId: b2bUser.id,
      clientId: client.id,
      hubId: hub.id,
      rentalType: "B2B",
      b2bRiderMgmt: "AML_MANAGED",
      b2cMode: null,
      securityDepositAmount: "5000",
      deletedAt: null,
    },
    create: {
      riderCode: "R-TEST-B2B",
      fullName: "Test B2B Rider",
      userId: b2bUser.id,
      rentalType: "B2B",
      b2bRiderMgmt: "AML_MANAGED",
      clientId: client.id,
      hubId: hub.id,
      securityDepositAmount: "5000",
      onboardedAt: new Date(),
    },
  });

  for (const registrationNumber of ["TS00ST1000", "TS01EH2000"]) {
    await prisma.vehicle.upsert({
      where: { registrationNumber },
      update: {
        assignedHubId: hub.id,
        baseLocationId: hub.id,
        batteryType: "SINGLE_BATTERY",
        status: "IDLE",
        isActive: true,
        deletedAt: null,
      },
      create: {
        registrationNumber,
        assignedHubId: hub.id,
        baseLocationId: hub.id,
        batteryType: "SINGLE_BATTERY",
        make: "Test",
        model: "EV",
      },
    });
  }

  console.log("Test seed complete.");
  console.log("Hub: TST-HUB | Client: TST-CLIENT");
  console.log("Rate cards: RC-TEST-B2C, RC-TEST-B2B");
  console.log("Riders: R-TEST-B2C, R-TEST-B2B (password = phone number)");
  console.log("Vehicles: TSTVEH1, TSTVEH2");
}

const isDirectExecution = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return resolve(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isDirectExecution) {
  main()
    .then(async () => {
      await prisma.$disconnect();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(error);
      await prisma.$disconnect();
      process.exit(1);
    });
}
