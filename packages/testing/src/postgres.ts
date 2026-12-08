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

/**
 * `pg.Pool`을 만들되 `end()`가 모든 연결의 소켓이 닫힌 뒤에 resolve되게 한다.
 * 풀을 닫은 직후 서버를 내리거나(`stop()`) 연결을 끊는(`DROP DATABASE ... WITH (FORCE)`) 테스트는 이것을 쓴다.
 * `new pg.Pool`을 그대로 쓰면 그 사이에 열린 연결이 서버의 `57P01`(terminating connection due to administrator command)을
 * 받아 처리되지 않은 오류가 되고, 테스트가 모두 통과해도 Vitest가 실패한다. 오류를 삼키지 않고 경합 자체를 없앤다.
 * 경합의 원인은 `@sillplate/db`의 `createDb` 주석에 있다(이 패키지는 db에 의존하지 않아 같은 처리를 따로 둔다).
 */
export function createTestPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(config)
  const open = new Set<pg.PoolClient>()
  pool.on('connect', (client) => open.add(client))
  // 'remove'는 클라이언트의 소켓이 닫힌('end') 뒤에 온다.
  pool.on('remove', (client) => open.delete(client))
  const allClosed = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (open.size > 0) return
        pool.off('remove', check)
        resolve()
      }
      pool.on('remove', check)
      check()
    })
  const end = pool.end.bind(pool)
  // Kysely의 destroy()도 이 end()를 부른다. 콜백 형태는 테스트에서 쓰지 않는다.
  pool.end = (async () => {
    await end()
    await allClosed()
  }) as pg.Pool['end']
  return pool
}
