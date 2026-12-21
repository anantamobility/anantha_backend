import type { NextFunction, Request, Response } from "express";
import prisma from "../../database/prismaClient.js";
import { Prisma } from "../../generated/prisma/client.js";
import { success } from "../../utils/http.js";
import { AppError } from "../../utils/errors.js";
import { getAuditActor, logAudit } from "../../utils/log.js";
import * as hubService from "../../services/hub.js";
import { vehicleListSelect } from "../../services/vehicle.js";
import type {
  CreateHubInput,
  ListHubsQuery,
  UpdateHubInput,
} from "../../validation/hub.js";
import type { AssignHubVehiclesInput } from "../../validation/vehicle.js";

export const createHub = async (req: Request, res: Response) => {
  const hub = await hubService.createHub(req.body as CreateHubInput, getAuditActor(req));
  return success(res, { hub }, 201);
};

export const getHubs = async (req: Request, res: Response) => {
  const result = await hubService.listHubs(req.query as unknown as ListHubsQuery);
  return success(res, result);
};

export const getHubById = async (req: Request, res: Response) => {
  const hub = await hubService.getHubById(req.params.id as string);
  return success(res, { hub });
};

export const updateHub = async (req: Request, res: Response) => {
  const hub = await hubService.updateHub(
    req.params.id as string,
    req.body as UpdateHubInput,
    getAuditActor(req)
  );
  return success(res, { hub });
};

export const deleteHub = async (req: Request, res: Response) => {
  await hubService.deleteHub(req.params.id as string, getAuditActor(req));
  return success(res, { message: "Hub deleted successfully" });
};

export const assignHubVehicles = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const hubId = req.params.id as string;
    const input = req.body as AssignHubVehiclesInput;
    const actor = getAuditActor(req);
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM hubs WHERE id = ${hubId} FOR UPDATE`;
      const hub = await tx.hub.findUnique({
        where: { id: hubId },
        select: { id: true, name: true, hubCode: true, isActive: true },
      });
      if (!hub) throw new AppError("Hub not found", 404);
      if (!hub.isActive) {
        throw new AppError("Hub is inactive and cannot receive vehicles", 409);
      }

      await tx.$queryRaw`
        SELECT id FROM vehicles
        WHERE id IN (${Prisma.join(input.vehicleIds)})
        FOR UPDATE
      `;
      const vehicles = await tx.vehicle.findMany({
        where: { id: { in: input.vehicleIds }, deletedAt: null },
        select: {
          id: true,
          registrationNumber: true,
          assignedHubId: true,
          baseLocationId: true,
        },
      });
      if (vehicles.length !== input.vehicleIds.length) {
        throw new AppError("One or more vehicles not found", 404);
      }

      const alreadyAssigned = vehicles.find(
        (vehicle) => vehicle.assignedHubId !== null || vehicle.baseLocationId !== null
      );
      if (alreadyAssigned) {
        throw new AppError(
          `Vehicle ${alreadyAssigned.registrationNumber} is already assigned to a hub`,
          409
        );
      }

      const updated = await tx.vehicle.updateMany({
        where: {
          id: { in: input.vehicleIds },
          assignedHubId: null,
          baseLocationId: null,
          deletedAt: null,
        },
        data: { assignedHubId: hub.id, baseLocationId: hub.id },
      });
      if (updated.count !== input.vehicleIds.length) {
        throw new AppError("One or more vehicles are already assigned to a hub", 409);
      }

      for (const vehicle of vehicles) {
        await logAudit({
          ...actor,
          action: "UPDATE",
          resource: "Vehicle",
          resourceId: vehicle.id,
          oldData: { assignedHubId: null, baseLocationId: null },
          newData: { assignedHubId: hub.id, baseLocationId: hub.id },
          summary: `${actor.userName} assigned vehicle ${vehicle.registrationNumber} to hub ${hub.name}.`,
          db: tx,
          throwOnError: true,
        });
      }

      const assigned = await tx.vehicle.findMany({
        where: { id: { in: input.vehicleIds } },
        select: vehicleListSelect,
      });
      const byId = new Map(assigned.map((vehicle) => [vehicle.id, vehicle]));

      return {
        hubId: hub.id,
        assignedCount: updated.count,
        vehicles: input.vehicleIds.map((id) => byId.get(id)!),
      };
    });
    return success(res, result);
  } catch (err) {
    next(AppError.fromPrisma(err, "Vehicles could not be assigned to the hub") ?? err);
  }
};
