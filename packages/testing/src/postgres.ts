import { randomBytes } from 'node:crypto'
import net from 'node:net'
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

/**
 * 같은 서버에 임의 이름 DB를 만들고 그 DB의 URL을 돌려준다.
 * `template`을 주면 그 DB를 본뜬다. 마이그레이션한 DB 하나를 본으로 두면 시험마다 마이그레이션을 돌리지 않아도 된다.
 * 본에 붙은 연결이 있으면 PostgreSQL이 거절하므로, 본을 만든 풀을 닫고 나서 부른다.
 */
export async function createTestDatabase(url: string, opts: { template?: string } = {}): Promise<string> {
  const name = `test_${randomBytes(8).toString('hex')}`
  const admin = new pg.Client({ connectionString: url })
  await admin.connect()
  try {
    // 이름은 위에서 만든 [a-z0-9_]뿐이라 식별자로 그대로 써도 안전하다.
    await admin.query(`CREATE DATABASE ${name}${opts.template ? ` TEMPLATE ${pg.escapeIdentifier(opts.template)}` : ''}`)
  } finally {
    await admin.end()
  }
  const next = new URL(url)
  next.pathname = `/${name}`
  return next.toString()
}

export type TestAppLogin = {
  /** 같은 DB에 앱 로그인으로 접속하는 URL. */
  url: string
  /** 로그인 이름. 서비스의 로그인 테이블 권한을 더 줄 때 쓴다. 소문자, 숫자, `_`뿐이라 SQL에 그대로 써도 된다. */
  role: string
}

/**
 * 슈퍼유저가 아닌 앱 로그인을 만든다. `withTenant`·`withSystem`을 빠뜨린 조직 테이블 쿼리가 이 로그인에서는 권한 오류로 드러난다.
 * 슈퍼유저 로그인은 RLS와 권한을 모두 무시하므로 같은 실수가 시험에서 보이지 않는다.
 *
 * `url`은 `startPostgres`·`createTestDatabase`가 준 슈퍼유저 URL이고, 그 DB에 core 마이그레이션(`@sillplate/db` 0.2.0 이상)이
 * 먼저 적용돼 있어야 한다. 조직과 무관한 테이블은 시험이 슈퍼유저 연결로 `GRANT … TO <role>`을 더 준다.
 * 역할은 서버 전체에 남는다. 컨테이너를 계속 쓰면 그 DB를 지운 뒤 `DROP ROLE`로 치운다.
 */
export async function createTestAppLogin(url: string): Promise<TestAppLogin> {
  const role = `test_app_${randomBytes(8).toString('hex')}`
  const password = randomBytes(16).toString('hex')
  const admin = new pg.Client({ connectionString: url })
  await admin.connect()
  try {
    // 이름과 비밀번호는 위에서 만든 [a-z0-9_]뿐이라 그대로 써도 안전하다. 한 번에 보내면 실패할 때 역할도 남지 않는다.
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'; SELECT core.grant_app_login('${role}')`)
  } finally {
    await admin.end()
  }
  const next = new URL(url)
  next.username = role
  next.password = password
  return { url: next.toString(), role }
}

/** `createDb`의 `CLOSE_TIMEOUT_MS`와 같은 값이다. 서버가 응답하지 않을 때만 쓰인다. */
const CLOSE_TIMEOUT_MS = 2_000

/**
 * `pg.Pool`을 만들되 `end()`가 모든 연결의 소켓이 닫힌 뒤에 끝나게 한다(서버가 응답하지 않으면 2초 뒤 남은 소켓을 끊고 끝난다).
 * 풀을 닫은 직후 서버를 내리거나(`stop()`) 연결을 끊는(`DROP DATABASE ... WITH (FORCE)`) 테스트는 이것을 쓴다.
 * `new pg.Pool`을 그대로 쓰면 그 사이에 열린 연결이 서버의 `57P01`(terminating connection due to administrator command)을
 * 받아 처리되지 않은 오류가 되고, 테스트가 모두 통과해도 Vitest가 실패한다. 오류를 삼키지 않고 경합 자체를 없앤다.
 * 경합과 상한의 이유는 `@sillplate/db`의 `createDb`(`trackConnections`) 주석에 있다(이 패키지는 db에 의존하지 않아 같은 처리를 따로 둔다).
 * 연결이 서버 쪽에서 끊긴 오류(쉬는 중이든 빌려 간 중이든)는 프로세스를 죽이지 않고 연결마다 많아야 한 줄을 `console.error`에 쓴다.
 */
export function createTestPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(config)
  logConnectionErrors(pool)
  const open = new Set<pg.PoolClient>()
  pool.on('connect', (client) => open.add(client))
  // 'remove'는 클라이언트의 소켓이 닫힌('end') 뒤에 온다.
  pool.on('remove', (client) => open.delete(client))
  const allClosed = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        for (const client of open) client.connection.stream.destroy()
      }, CLOSE_TIMEOUT_MS)
      const check = () => {
        if (open.size > 0) return
        clearTimeout(timer)
        pool.off('remove', check)
        resolve()
      }
      pool.on('remove', check)
      check()
    })
  const end = pool.end.bind(pool)
  const endAndWait = async () => {
    await end()
    await allClosed()
  }
  // Kysely의 destroy()도 이 end()를 부른다. 콜백 형태는 pg.Pool처럼 끝나면(실패면 오류를 넘겨) 콜백을 부른다.
  pool.end = ((callback?: (err?: Error) => void) => {
    if (!callback) return endAndWait()
    endAndWait().then(() => callback(), callback)
  }) as pg.Pool['end']
  return pool
}

/**
 * 연결이 끊긴 오류를 쉬는 동안과 빌려 간 동안 모두 받아 연결마다 많아야 한 번 `console.error`에 쓴다.
 * 왜 'acquire'~'release'에 직접 리스너를 달고 연결마다 많아야 한 번 쓰는지는 `@sillplate/db`의 `forwardConnectionErrors` 주석에 있다
 * (이 패키지는 db에 의존하지 않아 같은 처리를 따로 둔다).
 */
function logConnectionErrors(pool: pg.Pool): void {
  const reported = new WeakSet<pg.PoolClient>()
  const log = (err: Error & { code?: string }, client: pg.PoolClient) => {
    if (reported.has(client)) return
    reported.add(client)
    console.error(`test pool: connection lost (${err.code ?? 'no code'}): ${err.message}`)
  }
  pool.on('error', log)
  const checkedOut = new WeakMap<pg.PoolClient, (err: Error) => void>()
  pool.on('acquire', (client) => {
    const listener = (err: Error) => log(err, client)
    checkedOut.set(client, listener)
    client.on('error', listener)
  })
  pool.on('release', (_err, client) => {
    const listener = checkedOut.get(client)
    if (!listener) return
    client.off('error', listener)
    checkedOut.delete(client)
  })
}

export type StallingProxy = {
  /** `url`의 호스트·포트를 프록시로 바꾼 URL. */
  url: string
  /** 이후로 양쪽 어느 쪽으로도 아무것도 전달하지 않고 연결도 닫지 않는다. 멈춘 서버나 끊긴 네트워크를 흉내 낸다. */
  stall(): void
  close(): Promise<void>
}

/** Postgres 앞에 두는 TCP 프록시. 서버가 응답하지 않을 때의 종료 경로를 시험할 때 쓴다. */
export async function startStallingProxy(url: string): Promise<StallingProxy> {
  const target = new URL(url)
  let stalled = false
  const sockets = new Set<net.Socket>()
  // allowHalfOpen: 클라이언트가 half-close(FIN)해도 자동으로 FIN을 돌려주지 않게 한다. 멈춘 뒤 FIN이 가면 흉내가 깨진다.
  const server = net.createServer({ allowHalfOpen: true }, (down) => {
    const up = net.connect({ host: target.hostname, port: Number(target.port), allowHalfOpen: true })
    for (const [from, to] of [
      [down, up],
      [up, down],
    ] as const) {
      sockets.add(from)
      from.on('data', (chunk) => {
        if (!stalled) to.write(chunk)
      })
      from.on('end', () => {
        if (!stalled) to.end()
      })
      // 프록시 자신의 소켓 오류다. 시험 대상 코드의 오류가 아니므로 반대쪽을 끊기만 한다.
      from.on('error', () => {
        if (!stalled) to.destroy()
      })
      from.on('close', () => {
        sockets.delete(from)
        if (!stalled) to.destroy()
      })
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const proxied = new URL(url)
  proxied.hostname = '127.0.0.1'
  proxied.port = String((server.address() as net.AddressInfo).port)
  return {
    url: proxied.toString(),
    stall: () => {
      stalled = true
    },
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
