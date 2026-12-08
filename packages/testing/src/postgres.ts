import { randomBytes } from 'node:crypto'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import pg from 'pg'

export type StartedPostgres = {
  /** 슈퍼유저로 접속하는 URL(기본 `postgres` DB). */
  url: string
  stop(): Promise<void>
}

/** 테스트 파일마다 한 번 띄운다. 테스트마다 격리가 필요하면 `createTestDatabase`로 DB를 새로 만든다. */
export async function startPostgres(): Promise<StartedPostgres> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start()
  return { url: container.getConnectionUri(), stop: () => container.stop().then(() => undefined) }
}

/** 같은 서버에 임의 이름 DB를 만들고 그 DB의 URL을 돌려준다. */
export async function createTestDatabase(url: string): Promise<string> {
  const name = `test_${randomBytes(8).toString('hex')}`
  const admin = new pg.Client({ connectionString: url })
  await admin.connect()
  try {
    // 이름은 위에서 만든 [a-z0-9_]뿐이라 식별자로 그대로 써도 안전하다.
    await admin.query(`CREATE DATABASE ${name}`)
  } finally {
    await admin.end()
  }
  const next = new URL(url)
  next.pathname = `/${name}`
  return next.toString()
}
