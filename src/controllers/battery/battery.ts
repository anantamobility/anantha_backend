import type { Request, Response } from "express";
import { success } from "../../utils/http.js";
import { getAuditActor } from "../../utils/log.js";
import * as batteryService from "../../services/battery.js";
import * as batteryMovementService from "../../services/batteryMovement.js";
import type {
  CreateBatteryInput,
  InstallBatteryInput,
  RemoveBatteryInput,
  UpdateBatteryInput,
} from "../../validation/battery.js";

export const createBattery = async (req: Request, res: Response) => {
  const battery = await batteryService.createBattery(
    req.body as CreateBatteryInput,
    getAuditActor(req)
  );
  return success(res, { battery }, 201);
};

export const getBatteries = async (_req: Request, res: Response) => {
  const batteries = await batteryService.listBatteries();
  return success(res, { batteries });
};

export const updateBattery = async (req: Request, res: Response) => {
  const battery = await batteryService.updateBattery(
    req.params.id as string,
    req.body as UpdateBatteryInput,
    getAuditActor(req)
  );
  return success(res, { battery });
};

export const getBatteryMovements = async (req: Request, res: Response) => {
  const movements = await batteryMovementService.listBatteryHistory(
    req.params.id as string
  );
  return success(res, { movements });
};

export const installBattery = async (req: Request, res: Response) => {
  const movement = await batteryMovementService.installBattery(
    req.body as InstallBatteryInput,
    getAuditActor(req)
  );
  return success(res, { movement }, 201);
};

export const removeBattery = async (req: Request, res: Response) => {
  const movement = await batteryMovementService.removeBatteryMovement(
    req.params.id as string,
    req.body as RemoveBatteryInput,
    getAuditActor(req)
  );
  return success(res, { movement });
};
