import { randomBytes } from 'node:crypto'
import { createTestDatabase } from '@sillplate/testing'
import pg from 'pg'
import { coreDbSource, createDb, getDbMode, runMigrations } from '../src/index.ts'
import type { DbHandle, DbMode } from '../src/index.ts'

export type Migrated = DbHandle & { url: string; mode: DbMode }

async function migrated(url: string, max: number): Promise<Migrated> {
  const handle = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: max }, { onError: () => undefined })
  await runMigrations({ pool: handle.pool, sources: [coreDbSource] })
  const mode = await getDbMode(handle.pool)
  if (!mode) throw new Error('db mode not recorded')
  return { ...handle, url, mode }
}

/** 슈퍼유저로 접속하는 DB(roles 모드). */
export const rolesDatabase = async (serverUrl: string, max = 3) => migrated(await createTestDatabase(serverUrl), max)

/** 역할을 만들 수 없는 로그인이 주인인 DB(single 모드). 로그인은 컨테이너와 함께 사라진다. */
export async function singleDatabase(serverUrl: string, max = 3): Promise<Migrated> {
  const url = new URL(await createTestDatabase(serverUrl))
  const role = `single_${randomBytes(6).toString('hex')}`
  const password = randomBytes(12).toString('hex')
  const admin = new pg.Client({ connectionString: serverUrl })
  await admin.connect()
  try {
    // 이름과 비밀번호는 위에서 만든 [a-z0-9_]뿐이다.
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER PASSWORD '${password}'`)
    await admin.query(`ALTER DATABASE ${url.pathname.slice(1)} OWNER TO ${role}`)
  } finally {
    await admin.end()
  }
  url.username = role
  url.password = password
  return migrated(url.toString(), max)
}

export async function asAdmin<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}
