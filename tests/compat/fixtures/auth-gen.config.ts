import { betterAuth } from 'better-auth'
import { PostgresDialect } from 'kysely'
import pg from 'pg'

export const auth = betterAuth({
  database: {
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: process.env.GEN_DATABASE_URL }) }),
    type: 'postgres',
    schemaName: 'core',
  },
  emailAndPassword: { enabled: true },
})
