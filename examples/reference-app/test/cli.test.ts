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
    for (const key of ['PUBLIC_URL', 'DATABASE_URL', 'SECRET_ENCRYPTION_KEYS']) expect(text).toContain(key)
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
    expect(before.out).toContain('남은 파일 2건:')
    expect(before.out).toContain('  - @sillplate/db 0001_core_foundation.sql')
    expect(before.out).toContain('  - @sillplate/db 0002_service_adoption.sql')

    const migrate = captureIo()
    expect(await runCli(['migrate'], env, migrate.io)).toBe(0)
    expect(migrate.out).toContain('적용: @sillplate/db 0001_core_foundation.sql')

    const after = captureIo()
    expect(await runCli(['migrate', 'status'], env, after.io)).toBe(0)
    // Testcontainers 사용자는 슈퍼유저라 역할을 만들 수 있다.
    expect(after.out).toEqual(['DB 모드: roles', '적용: 2건', '남은 파일: 없음'])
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

  it('exits 2 on usage errors', async () => {
    for (const argv of [['bogus'], ['migrate', 'nope'], ['config'], ['serve', '--nope']]) {
      const { err, io } = captureIo()
      expect(await runCli(argv, {}, io)).toBe(2)
      expect(err.join('\n')).toContain('사용법')
    }
  })
})
