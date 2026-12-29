import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import type { AuditActor } from "../utils/log.js";
import type { CreateBatteryInput } from "../validation/battery.js";
import type { BatteryImportRowInput } from "../validation/batteryImport.js";
import { createBattery } from "./battery.js";

export type BatteryImportRowResult = {
  rowIndex: number;
  ok: boolean;
  errors: string[];
  payload?: CreateBatteryInput;
};

export type BatteryImportValidateResult = {
  summary: {
    total: number;
    valid: number;
    invalid: number;
  };
  results: BatteryImportRowResult[];
};

export type BatteryImportCommitResult = {
  summary: {
    total: number;
    created: number;
    failed: number;
  };
  results: Array<{
    rowIndex: number;
    ok: boolean;
    id?: string;
    batteryNumber?: string;
    errors?: string[];
  }>;
};

/** Check every row. Does NOT create batteries. */
export async function validateBatteryImportRows(
  rows: BatteryImportRowInput[]
): Promise<BatteryImportValidateResult> {
  const existing = await prisma.battery.findMany({
    where: { batteryNumber: { in: rows.map((row) => row.batteryNumber) } },
    select: { batteryNumber: true },
  });
  const existingNumbers = new Set(existing.map((b) => b.batteryNumber));
  const seenInFile = new Set<string>();

  const results = rows.map((row, rowIndex): BatteryImportRowResult => {
    const errors: string[] = [];
    const { batteryNumber } = row;

    if (seenInFile.has(batteryNumber)) {
      errors.push(`Duplicate batteryNumber in file: ${batteryNumber}`);
    } else {
      seenInFile.add(batteryNumber);
    }

    if (existingNumbers.has(batteryNumber)) {
      errors.push(`Battery already exists with batteryNumber: ${batteryNumber}`);
    }

    if (errors.length > 0) {
      return { rowIndex, ok: false, errors };
    }
    return { rowIndex, ok: true, errors: [], payload: row };
  });

  const valid = results.filter((result) => result.ok).length;

  return {
    summary: { total: rows.length, valid, invalid: rows.length - valid },
    results,
  };
}

/**
 * Re-validate rows, then create only the valid ones.
 * Partial success: one failed row does not stop the others.
 */
export async function importBatteries(
  rows: BatteryImportRowInput[],
  actor: AuditActor
): Promise<BatteryImportCommitResult> {
  const validated = await validateBatteryImportRows(rows);
  const results: BatteryImportCommitResult["results"] = [];
  let created = 0;

  for (const row of validated.results) {
    if (!row.ok || !row.payload) {
      results.push({ rowIndex: row.rowIndex, ok: false, errors: row.errors });
      continue;
    }

    try {
      const battery = await createBattery(row.payload, actor);
      created += 1;
      results.push({
        rowIndex: row.rowIndex,
        ok: true,
        id: battery.id,
        batteryNumber: battery.batteryNumber,
      });
    } catch (err) {
      results.push({
        rowIndex: row.rowIndex,
        ok: false,
        errors: [err instanceof AppError ? err.message : "Failed to create battery"],
      });
    }
  }

  return {
    summary: { total: rows.length, created, failed: rows.length - created },
    results,
  };
}
