import prisma from "../../database/prismaClient.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { RiderReportQuery } from "../../validation/reports.js";
import {
  reportDateRange,
  reportPagination,
  type ReportResult,
} from "./common.js";

const columns = [
  { key: "riderCode", header: "Rider Code" },
  { key: "fullName", header: "Full Name" },
  { key: "phoneNumber", header: "Phone" },
  { key: "email", header: "Email" },
  { key: "status", header: "Status" },
  { key: "rentalType", header: "Rental Type" },
  { key: "b2cMode", header: "B2C Mode" },
  { key: "b2bRiderMgmt", header: "B2B Rider Management" },
  { key: "clientCode", header: "Client Code" },
  { key: "clientName", header: "Client" },
  { key: "hubCode", header: "Hub Code" },
  { key: "hubName", header: "Hub" },
  { key: "rentalCount", header: "Rentals" },
  { key: "depositCount", header: "Deposits" },
  { key: "collectionCount", header: "Collections" },
  { key: "onboardedAt", header: "Onboarded At" },
  { key: "createdAt", header: "Created At" },
];

export async function riderReport(query: RiderReportQuery): Promise<ReportResult> {
  const { startDate, endDate } = reportDateRange(query);
  const where: Prisma.RiderWhereInput = {
    deletedAt: null,
    createdAt: { gte: startDate, lte: endDate },
  };

  if (query.status) where.user = { status: query.status };
  if (query.rentalType) where.rentalType = query.rentalType;
  if (query.hubId) where.hubId = query.hubId;
  if (query.clientId) where.clientId = query.clientId;
  if (query.search) {
    where.OR = [
      { riderCode: { contains: query.search, mode: "insensitive" } },
      { fullName: { contains: query.search, mode: "insensitive" } },
      { user: { phoneNumber: { contains: query.search, mode: "insensitive" } } },
      { user: { email: { contains: query.search, mode: "insensitive" } } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.rider.findMany({
      where,
      select: {
        id: true,
        riderCode: true,
        fullName: true,
        rentalType: true,
        b2cMode: true,
        b2bRiderMgmt: true,
        onboardedAt: true,
        createdAt: true,
        user: { select: { phoneNumber: true, email: true, status: true } },
        client: { select: { clientCode: true, name: true } },
        hub: { select: { hubCode: true, name: true } },
        _count: {
          select: {
            rentals: true,
            collections: true,
          },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.rider.count({ where }),
  ]);
  const depositCounts = await prisma.rental.groupBy({
    by: ["riderId"],
    where: {
      riderId: { in: rows.map((row) => row.id) },
      deposit: { isNot: null },
    },
    _count: { _all: true },
  });
  const depositCountByRider = new Map(
    depositCounts.map((row) => [row.riderId, row._count._all])
  );

  return {
    name: "riders",
    columns,
    filters: {
      startDate,
      endDate,
      status: query.status,
      rentalType: query.rentalType,
      hubId: query.hubId,
      clientId: query.clientId,
      search: query.search,
    },
    rows: rows.map((row) => ({
      riderCode: row.riderCode,
      fullName: row.fullName,
      phoneNumber: row.user?.phoneNumber ?? "",
      email: row.user?.email ?? "",
      status: row.user?.status ?? "",
      rentalType: row.rentalType ?? "",
      b2cMode: row.b2cMode ?? "",
      b2bRiderMgmt: row.b2bRiderMgmt ?? "",
      clientCode: row.client?.clientCode ?? "",
      clientName: row.client?.name ?? "",
      hubCode: row.hub?.hubCode ?? "",
      hubName: row.hub?.name ?? "",
      rentalCount: row._count.rentals,
      depositCount: depositCountByRider.get(row.id) ?? 0,
      collectionCount: row._count.collections,
      onboardedAt: row.onboardedAt,
      createdAt: row.createdAt,
    })),
    pagination: reportPagination(query, total),
  };
}
