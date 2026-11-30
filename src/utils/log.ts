import prisma from "../database/prismaClient.js";
import type { Request } from "express";
import { Prisma } from "../generated/prisma/client.js";
import type { UserContext } from "../types/express.js";
import { AppError } from "./errors.js";

/**
 * Why: Prisma Json only accepts plain JSON. Decimal/Date often slip through
 * `instanceof` checks after bundling on Vercel, so stringify via toJSON instead.
 */
function toJsonSafe(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value, (_key, nested) => {
      if (typeof nested === "bigint") return nested.toString();
      // Duck-type Prisma Decimal when instanceof fails across bundle copies.
      if (
        nested !== null &&
        typeof nested === "object" &&
        typeof (nested as { toFixed?: unknown }).toFixed === "function" &&
        typeof (nested as { toDecimalPlaces?: unknown }).toDecimalPlaces ===
          "function"
      ) {
        return String(nested);
      }
      return nested;
    }),
  ) as Prisma.InputJsonValue;
}

export interface AuditActor {
  req: Request;
  user: UserContext;
  userId: string;
  userName: string;
  userRole: string;
}

/**
 * Builds the audit actor from the authenticated request. Routes using audit
 * logging must run verifyToken first.
 */
export function getAuditActor(req: Request): AuditActor {
  const user = req.user;
  if (!user) {
    throw new AppError("Unauthenticated audit actor", 401);
  }
  return {
    req,
    user,
    userId: user.id,
    userName: user.name,
    userRole: user.role,
  };
}

interface AuditParams {
  req: Request;          // Pass full request to extract IP/UserAgent
  userId: string;        // The actor (Admin/Manager ID)
  userName: string,
  userRole: string,
  action: string;        // 'UPDATE', 'CREATE', 'DELETE', 'APPROVE', etc.
  resource: string;      // 'user', 'role'
  resourceId: string;    // ID of the target resource
  oldData?: any;         // State BEFORE change (pass null for Create)
  newData?: any;         // State AFTER change (pass null for Delete)
  status?: 'SUCCESS' | 'FAILURE';
  summary: string;
  db?: Prisma.TransactionClient; // Transaction client, so audit commits with the change
  throwOnError?: boolean;        // When true, audit failures roll back the transaction
}

export const logAudit = async({
    req,
    userId,
    userName,
    userRole,
    action,
    resource,
    resourceId,
    oldData,
    newData,
    status = 'SUCCESS',
    summary,
    db = prisma,
    throwOnError = false
}: AuditParams) =>{
    try {
        let changes: any = {}

        if(action==='UPDATE' && oldData && newData){
            Object.keys(newData).forEach( (key) => {
                const oldVal = oldData[key];
                const newVal = newData[key];

                if (key === 'updatedAt' || key === 'createdAt') return;

                // Why: stringify can throw on Decimal/odd values; never fail the business write for a diff.
                let oldJson = "";
                let newJson = "";
                try {
                  oldJson = JSON.stringify(oldVal);
                  newJson = JSON.stringify(newVal);
                } catch {
                  changes[key] = {
                    old: String(oldVal ?? null),
                    new: String(newVal ?? null),
                  };
                  return;
                }

                if (oldJson !== newJson) {
                    changes[key] = {
                        old: oldVal ?? null,
                        new: newVal ?? null
                    }
                }
            })
            if (Object.keys(changes).length === 0) changes = "No field changes detected";
        } else {
            if (oldData) changes.old = oldData;
            if (newData) changes.new = newData;
        }

        // Why: on Vercel serverless req.socket is often undefined; bare .remoteAddress threw → audit 500.
        const forwarded = req.headers["x-forwarded-for"];
        const ipAddress =
          (typeof forwarded === "string" ? forwarded : forwarded?.[0]) ||
          req.socket?.remoteAddress ||
          "";
        const userAgent = req.get("User-Agent") || "Unknown";
        await db.auditLog.create({
            data: {
              userId,
              userName,
              userRole,
              action,
              resource,
              resourceId,
              ipAddress,
              userAgent,
              status,
              changes: toJsonSafe(changes),
              summary
            }
        });

    } catch (error) {
        console.error("FAILED TO LOG AUDIT:", error);
        if (throwOnError) {
          throw new AppError("The change was not saved because the audit record failed", 500);
        }
    }
}
