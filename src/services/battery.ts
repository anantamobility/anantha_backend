import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import type {
  CreateBatteryInput,
  UpdateBatteryInput,
} from "../validation/battery.js";

export const batterySelect = {
  id: true,
  batteryNumber: true,
  modelNumber: true,
  brand: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

const activeMovementSelect = {
  id: true,
  slot: true,
  startDate: true,
  vehicle: { select: { id: true, registrationNumber: true } },
} as const;

export async function createBattery(input: CreateBatteryInput, actor: AuditActor) {
  try {
    return await prisma.$transaction(async (tx) => {
      const battery = await tx.battery.create({
        data: {
          batteryNumber: input.batteryNumber,
          modelNumber: input.modelNumber ?? null,
          brand: input.brand ?? null,
          isActive: input.isActive ?? true,
        },
        select: batterySelect,
      });

      await logAudit({
        ...actor,
        action: "CREATE",
        resource: "Battery",
        resourceId: battery.id,
        newData: battery,
        summary: `${actor.userName} created battery ${battery.batteryNumber}.`,
        db: tx,
        throwOnError: true,
      });

      return battery;
    });
  } catch (err) {
    throw AppError.fromPrisma(
      err,
      "A battery with this battery number already exists"
    ) ?? err;
  }
}

export async function listBatteries() {
  const batteries = await prisma.battery.findMany({
    select: {
      ...batterySelect,
      movements: {
        where: { status: "ACTIVE" },
        select: activeMovementSelect,
        take: 1,
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return batteries.map(({ movements, ...battery }) => ({
    ...battery,
    activeMovement: movements[0] ?? null,
  }));
}

export async function updateBattery(
  id: string,
  input: UpdateBatteryInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.battery.findUnique({ where: { id } });
      if (!existing) {
        throw new AppError("Battery not found", 404);
      }

      const data: Prisma.BatteryUpdateInput = {};
      if (input.modelNumber !== undefined) data.modelNumber = input.modelNumber;
      if (input.brand !== undefined) data.brand = input.brand;
      if (input.isActive !== undefined) data.isActive = input.isActive;

      const battery = await tx.battery.update({
        where: { id },
        data,
        select: batterySelect,
      });

      await logAudit({
        ...actor,
        action: "UPDATE",
        resource: "Battery",
        resourceId: battery.id,
        oldData: existing,
        newData: battery,
        summary: `${actor.userName} updated battery ${battery.batteryNumber}.`,
        db: tx,
        throwOnError: true,
      });

      return battery;
    });
  } catch (err) {
    throw AppError.fromPrisma(err, "Battery could not be updated") ?? err;
  }
}
