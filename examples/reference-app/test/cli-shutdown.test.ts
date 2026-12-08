import { createTestDatabase, startPostgres } from '@sillplate/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { captureIo, freePort, validEnv } from './helpers.ts'

// 정상 종료에서 app.close()가 던져도 DB 풀은 닫혀야 한다. 서버와 풀의 close를 감싸 호출 여부를 본다.
const closed = vi.hoisted(() => ({ pool: 0 }))

vi.mock('@sillplate/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sillplate/db')>()
  return {
    ...actual,
    createDb: (...args: Parameters<typeof actual.createDb>) => {
      const handle = actual.createDb(...args)
      const close = handle.close.bind(handle)
      handle.close = async () => {
        closed.pool += 1
        await close()
      }
      return handle
    },
  }
})

vi.mock('../src/server.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server.ts')>()
  return {
    ...actual,
    buildServer: async (...args: Parameters<typeof actual.buildServer>) => {
      const app = await actual.buildServer(...args)
      const close = app.close.bind(app)
      app.close = (async () => {
        await close()
        throw new Error('close failed')
      }) as unknown as typeof app.close
      return app
    },
  }
})

const { runCli } = await import('../src/cli.ts')

let server: Awaited<ReturnType<typeof startPostgres>>
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  await server?.stop()
})

it('serve closes the DB pool even when app.close() throws on a normal stop', async () => {
  const env = {
    ...validEnv(await createTestDatabase(server.url)),
    MIGRATE_ON_START: 'true',
    HOST: '127.0.0.1',
    PORT: String(await freePort()),
  }
  const { err, io } = captureIo()
  const code = await runCli(['serve'], env, io, { stop: AbortSignal.abort() })
  expect(code).toBe(1)
  expect(err.join('\n')).toContain('close failed')
  expect(closed.pool).toBe(1)
}, 30_000)
