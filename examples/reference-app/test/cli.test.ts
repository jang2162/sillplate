import { createTestDatabase, startPostgres } from '@sillplate/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { captureIo, freePort, validEnv } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  await server?.stop()
})

describe('reference-app cli', () => {
  it('config check exits 1 listing all issues', async () => {
    const { err, io } = captureIo()
    expect(await runCli(['config', 'check'], {}, io)).toBe(1)
    const text = err.join('\n')
    for (const key of ['PUBLIC_URL', 'DATABASE_URL', 'AUTH_SECRET', 'SECRET_ENCRYPTION_KEYS']) expect(text).toContain(key)
  })

  it('serve refuses with pending migrations', async () => {
    const { err, io } = captureIo()
    expect(await runCli(['serve'], validEnv(await createTestDatabase(server.url)), io)).toBe(1)
    expect(err.join('\n')).toContain('먼저 실행하세요: reference-app migrate')
  })

  it('migrate then migrate status shows none pending', async () => {
    const env = validEnv(await createTestDatabase(server.url))
    const before = captureIo()
    expect(await runCli(['migrate', 'status'], env, before.io)).toBe(0)
    expect(before.out).toContain('남은 파일 4건:')
    expect(before.out).toContain('  - @sillplate/db 0001_core_foundation.sql')
    expect(before.out).toContain('  - @sillplate/db 0002_service_adoption.sql')
    expect(before.out).toContain('  - @sillplate/auth 0001_auth.sql')
    expect(before.out).toContain('  - @sillplate/auth 0002_second_factor.sql')

    const migrate = captureIo()
    expect(await runCli(['migrate'], env, migrate.io)).toBe(0)
    expect(migrate.out).toContain('적용: @sillplate/db 0001_core_foundation.sql')

    const after = captureIo()
    expect(await runCli(['migrate', 'status'], env, after.io)).toBe(0)
    // Testcontainers 사용자는 슈퍼유저라 역할을 만들 수 있다.
    expect(after.out).toEqual(['DB 모드: roles', '적용: 4건', '남은 파일: 없음'])
  })

  it('config check reports the DB mode when the DB is reachable', async () => {
    const env = validEnv(await createTestDatabase(server.url))
    await runCli(['migrate'], env, captureIo().io)
    const { out, err, io } = captureIo()
    expect(await runCli(['config', 'check'], env, io)).toBe(0)
    expect(out[0]).toBe('설정 정상')
    expect(out).toContain('SECRET_ENCRYPTION_KEYS=****')
    expect(out.at(-1)).toBe('DB 모드: roles')
    expect(err).toEqual([])
  })

  it('config check still exits 0 when the DB is unreachable', async () => {
    const { out, io } = captureIo()
    expect(await runCli(['config', 'check'], validEnv('postgres://u:p@127.0.0.1:1/x'), io)).toBe(0)
    expect(out.at(-1)).toBe('DB 모드: 확인 못 함(연결 실패)')
  })

  it('serve with MIGRATE_ON_START applies migrations, becomes ready and exits 0 when stopped', async () => {
    const env = {
      ...validEnv(await createTestDatabase(server.url)),
      MIGRATE_ON_START: 'true',
      HOST: '127.0.0.1',
      PORT: String(await freePort()),
    }
    const { err, io } = captureIo()
    const stop = new AbortController()
    let listening!: (url: string) => void
    const url = new Promise<string>((resolve) => (listening = resolve))
    const running = runCli(['serve'], env, io, { stop: stop.signal, onListening: listening })
    try {
      const base = await Promise.race([
        url,
        running.then((code) => {
          throw new Error(`serve exited ${code}: ${err.join('\n')}`)
        }),
      ])
      const ready = await fetch(`${base}/ready`)
      stop.abort()
      expect(await running).toBe(0)
      expect(ready.status).toBe(200)
      expect(await ready.json()).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok' } })
    } finally {
      // 단언이 실패해도 서버와 풀이 남지 않게 한다. 이미 닫혔으면 abort는 아무 일도 하지 않는다.
      stop.abort()
      await running.catch(() => undefined)
    }

    const status = captureIo()
    await runCli(['migrate', 'status'], env, status.io)
    expect(status.out).toContain('남은 파일: 없음')
  }, 30_000)

  it('serve stops right after starting when the stop signal is already aborted', async () => {
    const env = {
      ...validEnv(await createTestDatabase(server.url)),
      MIGRATE_ON_START: 'true',
      HOST: '127.0.0.1',
      PORT: String(await freePort()),
    }
    const { err, io } = captureIo()
    const code = await Promise.race([
      runCli(['serve'], env, io, { stop: AbortSignal.abort() }),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 15_000)),
    ])
    expect(code, err.join('\n')).toBe(0)
  }, 30_000)

  it('grant-app-login makes a login that can serve', async () => {
    const url = await createTestDatabase(server.url)
    const env = validEnv(url)
    expect(await runCli(['migrate'], env, captureIo().io)).toBe(0)
    // 주소에 비밀번호가 있으면 PGPASSWORD로 로그인을 만들지 않는다.
    const refused = captureIo()
    expect(await runCli(['grant-app-login', 'refapp_app'], { ...env, PGPASSWORD: 'p@ss/w:rd#' }, refused.io)).toBe(1)
    expect(refused.err.join()).toContain('refapp_app')

    const { grantAppLogin, createDb } = await import('@sillplate/db')
    const owner = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 1 })
    await grantAppLogin({ pool: owner.pool, login: 'refapp_app', password: 'pw' })
    await owner.close()
    expect(await runCli(['grant-app-login', 'refapp_app'], env, captureIo().io)).toBe(0)
    const app = new URL(url)
    app.username = 'refapp_app'
    app.password = 'pw'
    const status = captureIo()
    expect(await runCli(['migrate', 'status'], validEnv(app.toString()), status.io)).toBe(0)
    expect(status.out).toContain('남은 파일: 없음')
  })

  it('config check --compose reads the merged configuration from stdin', async () => {
    const environment = validEnv('postgres://refapp_app@refapp-db:5432/refapp')
    const check = async (extra: Record<string, string>) => {
      const captured = captureIo()
      const stdin = async () => JSON.stringify({ services: { app: { environment: { ...environment, ...extra } } } })
      const code = await runCli(['config', 'check', '--compose', 'app'], {}, { ...captured.io, stdin })
      return { code, text: [...captured.out, ...captured.err].join('\n') }
    }
    const ok = await check({})
    expect(ok.code).toBe(0)
    expect(ok.text).not.toContain(environment.SECRET_ENCRYPTION_KEYS)
    expect(await check({ REFAPP_HELLO: 'old' })).toMatchObject({
      code: 1,
      text: expect.stringContaining('REFAPP_HELLO: 이름이 REFAPP_GREETING'),
    })
    expect(await check({ REFAPP_HELLO: 'same', REFAPP_GREETING: 'same' })).toMatchObject({ code: 0 })
    expect(await check({ DEPLOYMENT_MODE: 'cloud' })).toMatchObject({ code: 1 })
    // 이미 쓰는 서버를 올리기 전에 걸러야 하는 것: 새 필수 값이 없거나, 없어진 토큰이 남았거나, 프록시를 적지 않았다.
    expect(await check({ AUTH_SECRET: '' })).toMatchObject({ code: 1, text: expect.stringContaining('AUTH_SECRET: 필수입니다') })
    const leftover = await check({ REFAPP_ADMIN_TOKEN: 'leftover-token-value', TRUST_PROXY: '' })
    expect(leftover.code).toBe(0)
    for (const text of ['REFAPP_ADMIN_TOKEN은(는) 더 이상 쓰지 않습니다', 'TRUST_PROXY가 없습니다']) expect(leftover.text).toContain(text)
    expect(leftover.text).not.toContain('leftover-token-value')
    expect(await runCli(['config', 'check', '--compose', 'app'], {}, captureIo().io)).toBe(1)
  })

  it('admin create makes the first admin before the server ever runs', async () => {
    const env = validEnv(await createTestDatabase(server.url))
    const early = captureIo()
    expect(await runCli(['setup', 'key'], env, early.io)).toBe(1)
    expect(early.err.join()).toContain('reference-app migrate')
    await runCli(['migrate'], env, captureIo().io)

    const { out, err, io } = captureIo()
    const askNewPassword = async () => 'correct horse battery staple'
    expect(await runCli(['admin', 'create', 'boss'], env, { ...io, askNewPassword }), err.join()).toBe(0)
    expect(out.join()).not.toContain('correct horse')
    const reset = captureIo()
    expect(await runCli(['admin', 'reset-link', '--reset-2fa', 'boss'], env, reset.io)).toBe(0)
    expect(reset.out.join('\n')).toContain('패스키가 모두 지워집니다')
    expect(await runCli(['admin', 'grant', '--reset-2fa', 'boss'], env, captureIo().io)).toBe(2)
    const list = captureIo()
    expect(await runCli(['admin', 'list'], env, list.io)).toBe(0)
    expect(list.out).toEqual(['boss  admin'])
    expect(await runCli(['setup', 'key'], env, captureIo().io)).toBe(1)
  })

  it('exits 2 on usage errors', async () => {
    for (const argv of [
      ['bogus'],
      ['migrate', 'nope'],
      ['config'],
      ['serve', '--nope'],
      ['serve', '--compose', 'app'],
      ['grant-app-login'],
      ['admin', 'create'],
      ['setup'],
    ]) {
      const { err, io } = captureIo()
      expect(await runCli(argv, {}, io)).toBe(2)
      expect(err.join('\n')).toContain('사용법')
    }
  })
})
