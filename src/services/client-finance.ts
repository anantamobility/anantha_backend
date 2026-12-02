import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { collectionSelect } from "./collection.js";
import type { ListClientCollectionsQuery } from "../validation/clientFinance.js";

type Tx = Prisma.TransactionClient;
type ClientDb = Pick<Tx, "client">;

type ClientRecord = {
  id: string;
  clientCode: string | null;
  name: string;
  isActive: boolean;
  deletedAt: Date | null;
};

async function assertClient(
  db: ClientDb,
  clientId: string,
  options: { requireActive?: boolean } = {}
): Promise<ClientRecord> {
  const client = await db.client.findUnique({
    where: { id: clientId },
    select: {
      id: true,
      clientCode: true,
      name: true,
      isActive: true,
      deletedAt: true,
    },
  });

  if (!client || client.deletedAt) {
    throw new AppError("Client not found", 404);
  }
  if (options.requireActive && !client.isActive) {
    throw new AppError(
      "Client is inactive and cannot be used for financial operations",
      409
    );
  }

  return client;
}

export async function listClientCollections(
  clientId: string,
  query: ListClientCollectionsQuery
) {
  const client = await assertClient(prisma, clientId);
  const { page, limit } = query;

  const where: Prisma.CollectionWhereInput = {
    clientId: client.id,
    payerType: "CLIENT",
  };
  if (query.paymentMethod) where.paymentMethod = query.paymentMethod;
  if (query.rentalId) where.rentalDue = { rentalId: query.rentalId };
  if (query.from || query.to) {
    where.receivedAt = {};
    if (query.from) where.receivedAt.gte = query.from;
    if (query.to) where.receivedAt.lte = query.to;
  }

  const orderBy: Prisma.CollectionOrderByWithRelationInput = {
    [query.sortBy]: query.sortOrder,
  };

  const [collections, total] = await Promise.all([
    prisma.collection.findMany({
      where,
      select: collectionSelect,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.collection.count({ where }),
  ]);

  return {
    client,
    collections,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}
