import prisma from "../database/prismaClient.js";
import type { Request } from "express";
import { Prisma } from "../generated/prisma/client.js";
import type { UserContext } from "../types/express.js";
import { AppError } from "./errors.js";

/** Why: Prisma Json rejects Decimal/Date objects; audit must store plain JSON or create fails with 500. */
function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toJsonSafe(nested);
    }
    return out;
  }
  return value;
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

                if( JSON.stringify(oldVal) !== JSON.stringify(newVal) ){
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

        const ipAddress = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '';
        const userAgent = req.get('User-Agent') || 'Unknown';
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
              changes: toJsonSafe(changes) as Prisma.InputJsonValue,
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
