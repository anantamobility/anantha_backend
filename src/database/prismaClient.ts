import envConfig from '../config/env.js'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.js'

const connectionString = envConfig.databaseUrl

// One session per serverless instance; the pooler multiplexes the rest.
const adapter = new PrismaPg({ connectionString, max: 1 })
const prisma = new PrismaClient({adapter});

export default prisma;
