import { BatteryType } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import type {
  InstallBatteryInput,
  RemoveBatteryInput,
} from "../validation/battery.js";

const ALLOWED_SLOTS: Record<BatteryType, readonly number[]> = {
  [BatteryType.SINGLE_BATTERY]: [1],
  [BatteryType.DOUBLE_BATTERY]: [1, 2],
};

export function isSlotAllowed(batteryType: BatteryType, slot: number) {
  return ALLOWED_SLOTS[batteryType].includes(slot);
}

export function hasRequiredBatteries(batteryType: BatteryType, installedCount: number) {
  if (batteryType === BatteryType.SINGLE_BATTERY) return installedCount === 1;
  return installedCount >= 1 && installedCount <= 2;
}

export const batteryMovementSelect = {
  id: true,
  batteryId: true,
  vehicleId: true,
  slot: true,
  status: true,
  startDate: true,
  endDate: true,
  installedById: true,
  removedById: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  battery: {
    select: {
      id: true,
      batteryNumber: true,
      modelNumber: true,
      brand: true,
    },
  },
  vehicle: { select: { id: true, registrationNumber: true } },
} as const;

export async function installBattery(input: InstallBatteryInput, actor: AuditActor) {
  try {
    return await prisma.$transaction(async (tx) => {
      // Lock order battery then vehicle, same in remove, to avoid deadlocks.
      await tx.$queryRaw`SELECT id FROM batteries WHERE id = ${input.batteryId} FOR UPDATE`;
      const battery = await tx.battery.findUnique({
        where: { id: input.batteryId },
        select: { id: true, batteryNumber: true, isActive: true },
      });

      if (!battery) {
        throw new AppError("Battery not found", 404);
      }
      if (!battery.isActive) {
        throw new AppError("Battery is inactive and cannot be installed", 409);
      }

      await tx.$queryRaw`SELECT id FROM vehicles WHERE id = ${input.vehicleId} FOR UPDATE`;
      const vehicle = await tx.vehicle.findUnique({
        where: { id: input.vehicleId },
        select: {
          id: true,
          registrationNumber: true,
          batteryType: true,
          isActive: true,
          status: true,
          deletedAt: true,
        },
      });

      if (!vehicle || vehicle.deletedAt) {
        throw new AppError("Vehicle not found", 404);
      }
      if (!vehicle.isActive) {
        throw new AppError("Vehicle is inactive and cannot receive a battery", 409);
      }
      if (vehicle.status === "DEPLOYED") {
        throw new AppError("Vehicle must be deployed in before installing a battery", 409);
      }
      if (!isSlotAllowed(vehicle.batteryType, input.slot)) {
        throw new AppError(
          `Slot ${input.slot} is not valid for a ${vehicle.batteryType} vehicle`,
          409
        );
      }

      const activeForBattery = await tx.batteryMovement.count({
        where: { batteryId: battery.id, status: "ACTIVE" },
      });
      if (activeForBattery > 0) {
        throw new AppError("Battery is already installed on a vehicle", 409);
      }

      const activeForSlot = await tx.batteryMovement.count({
        where: { vehicleId: vehicle.id, slot: input.slot, status: "ACTIVE" },
      });
      if (activeForSlot > 0) {
        throw new AppError(`Vehicle already has a battery in slot ${input.slot}`, 409);
      }

      const movement = await tx.batteryMovement.create({
        data: {
          batteryId: battery.id,
          vehicleId: vehicle.id,
          slot: input.slot,
          status: "ACTIVE",
          startDate: new Date(),
          installedById: actor.userId,
          notes: input.notes ?? null,
        },
        select: batteryMovementSelect,
      });

      await logAudit({
        ...actor,
        action: "CREATE",
        resource: "BatteryMovement",
        resourceId: movement.id,
        newData: {
          batteryId: battery.id,
          vehicleId: vehicle.id,
          slot: input.slot,
          startDate: movement.startDate,
          notes: movement.notes,
        },
        summary: `${actor.userName} installed battery ${battery.batteryNumber} on vehicle ${vehicle.registrationNumber} slot ${input.slot}.`,
        db: tx,
        throwOnError: true,
      });

      return movement;
    });
  } catch (err) {
    throw AppError.fromPrisma(err, "Battery could not be installed") ?? err;
  }
}

export async function removeBatteryMovement(
  id: string,
  input: RemoveBatteryInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const initial = await tx.batteryMovement.findUnique({
        where: { id },
        select: { batteryId: true, vehicleId: true },
      });
      if (!initial) {
        throw new AppError("Battery movement not found", 404);
      }

      await tx.$queryRaw`SELECT id FROM batteries WHERE id = ${initial.batteryId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM vehicles WHERE id = ${initial.vehicleId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM battery_movements WHERE id = ${id} FOR UPDATE`;

      const movement = await tx.batteryMovement.findUnique({
        where: { id },
        select: {
          id: true,
          slot: true,
          status: true,
          startDate: true,
          battery: { select: { batteryNumber: true } },
          vehicle: { select: { registrationNumber: true, status: true } },
        },
      });

      if (!movement) {
        throw new AppError("Battery movement not found", 404);
      }
      if (movement.status !== "ACTIVE") {
        throw new AppError(
          `Only an ACTIVE battery movement can be removed (current status: ${movement.status})`,
          409
        );
      }
      if (movement.vehicle.status === "DEPLOYED") {
        throw new AppError("Vehicle must be deployed in before removing a battery", 409);
      }

      const endDate = new Date();
      if (endDate.getTime() < movement.startDate.getTime()) {
        throw new AppError("endDate cannot be before the movement start date", 400);
      }

      const updated = await tx.batteryMovement.update({
        where: { id },
        data: {
          status: "COMPLETED",
          endDate,
          removedById: actor.userId,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
        select: batteryMovementSelect,
      });

      await logAudit({
        ...actor,
        action: "UPDATE",
        resource: "BatteryMovement",
        resourceId: movement.id,
        oldData: { status: movement.status },
        newData: {
          status: "COMPLETED",
          endDate,
          removedById: actor.userId,
          notes: updated.notes,
        },
        summary: `${actor.userName} removed battery ${movement.battery.batteryNumber} from vehicle ${movement.vehicle.registrationNumber} slot ${movement.slot}.`,
        db: tx,
        throwOnError: true,
      });

      return updated;
    });
  } catch (err) {
    throw AppError.fromPrisma(err, "Battery could not be removed") ?? err;
  }
}

export async function listBatteryHistory(batteryId: string) {
  const battery = await prisma.battery.findUnique({
    where: { id: batteryId },
    select: { id: true },
  });
  if (!battery) {
    throw new AppError("Battery not found", 404);
  }

  return prisma.batteryMovement.findMany({
    where: { batteryId },
    select: batteryMovementSelect,
    orderBy: { startDate: "desc" },
  });
}
