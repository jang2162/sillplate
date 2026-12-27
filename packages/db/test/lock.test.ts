import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startPostgres, startStallingProxy } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../src/index.ts'
import type { DbHandle } from '../src/index.ts'
import {
  acquireServerLock,
  classifySqliteError,
  DirectoryLockedError,
  lockDirectory,
  LockUnsupportedError,
  ServerLockedError,
} from '../src/lock.ts'
import type { ServerLock } from '../src/lock.ts'
import { asAdmin } from './helpers.ts'

describe('lockDirectory', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'sillplate-lock-'))
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  it('creates the folder and lets one holder in at a time', async () => {
    const dir = join(root, 'orgs', 'a')
    const unlock = await lockDirectory(dir)
    await expect(lockDirectory(dir, { waitMs: 0 })).rejects.toThrow(DirectoryLockedError)
    // 이름이 다르면 서로를 모른다. 앱이 쓰던 이름을 줘야 하는 까닭이다.
    ;(await lockDirectory(dir, { waitMs: 0, file: 'server.lock' }))()
    const waiting = lockDirectory(dir, { waitMs: 5_000 })
    unlock()
    unlock()
    ;(await waiting)()
  })

  it('is released when the process that holds it is killed', async () => {
    const dir = join(root, 'child')
    const script = fileURLToPath(new URL('./fixtures/hold-directory.ts', import.meta.url))
    const child = spawn(process.execPath, ['--conditions=@sillplate/source', script, dir], { stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      await once(child.stdout, 'data')
      await expect(lockDirectory(dir, { waitMs: 0 })).rejects.toThrow(DirectoryLockedError)
    } finally {
      child.kill('SIGKILL')
      await once(child, 'exit')
    }
    ;(await lockDirectory(dir, { waitMs: 2_000 }))()
  })

  it('tells a file system without locks from other failures', async () => {
    expect(classifySqliteError({ errcode: 5 }, root)).toBe('busy')
    // SQLITE_IOERR_LOCK
    expect(classifySqliteError({ errcode: 3850 }, root)).toBeInstanceOf(LockUnsupportedError)
    await writeFile(join(root, 'plain'), 'not a database, only a file that is long enough to have a header'.repeat(20))
    const err = await lockDirectory(root, { file: 'plain', waitMs: 0 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(LockUnsupportedError)
  })
})

describe('acquireServerLock', () => {
  let server: Awaited<ReturnType<typeof startPostgres>>
  const handles: DbHandle[] = []
  const locks: ServerLock[] = []
  beforeAll(async () => {
    server = await startPostgres()
  }, 180_000)
  afterEach(async () => {
    for (const lock of locks.splice(0)) await lock.release()
    for (const handle of handles.splice(0)) await handle.close()
  })
  afterAll(() => server?.stop())

  function pool(url = server.url, max = 2) {
    const handle = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: max }, { onError: () => undefined, connectionTimeoutMs: 1_000 })
    handles.push(handle)
    return handle.pool
  }
  async function acquire(...args: Parameters<typeof acquireServerLock>) {
    const lock = await acquireServerLock(...args)
    locks.push(lock)
    return lock
  }
  /** advisory lock을 쥔 세션을 모두 끊는다. */
  const cut = () =>
    asAdmin(server.url, (admin) => admin.query("SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted"))

  it('allows one server, and the next one right after release', async () => {
    const first = await acquire(pool(), { key: 'notes:serve' })
    expect(first.held).toBe(true)
    await expect(acquireServerLock(pool(), { key: 'notes:serve', waitMs: 0 })).rejects.toThrow(ServerLockedError)
    await acquire(pool(), { key: 'other:serve', waitMs: 0 })
    await first.release()
    expect(first.held).toBe(false)
    await acquire(pool(), { key: 'notes:serve', waitMs: 0 })
  })

  it.each([
    ['a number', 57020261226, '57020261226'],
    ['a string', 'dodok-server:serve', "hashtextextended('dodok-server:serve', 0)"],
  ])('uses the same key an older version took by hand: %s', async (_name, key, expression) => {
    await asAdmin(server.url, async (old) => {
      await old.query(`SELECT pg_advisory_lock(${expression})`)
      await expect(acquireServerLock(pool(), { key, waitMs: 0 })).rejects.toThrow(ServerLockedError)
    })
    await acquire(pool(), { key, waitMs: 5_000 })
  })

  it('tells once that it is waiting, and only when it waits', async () => {
    const first = await acquire(pool(), { key: 'wait' })
    const onWaiting = vi.fn()
    await expect(acquireServerLock(pool(), { key: 'wait', waitMs: 0, onWaiting })).rejects.toThrow(ServerLockedError)
    await acquire(pool(), { key: 'free', onWaiting })
    expect(onWaiting).not.toHaveBeenCalled()
    // 한 번 넘게 물어볼 만큼 기다리게 한다.
    await expect(acquireServerLock(pool(), { key: 'wait', waitMs: 1_200, onWaiting })).rejects.toThrow(ServerLockedError)
    expect(onWaiting).toHaveBeenCalledOnce()
    const next = acquire(pool(), { key: 'wait', onWaiting })
    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledTimes(2))
    await first.release()
    expect((await next).held).toBe(true)
  })

  it('takes the lock again after the connection is cut', async () => {
    const onLost = vi.fn()
    const onRegained = vi.fn()
    const onTaken = vi.fn()
    const lock = await acquire(pool(), { key: 'k', onLost, onRegained, onTaken })
    await cut()
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(onRegained).toHaveBeenCalledOnce(), 5_000)
    expect(lock.held).toBe(true)
    expect(onTaken).not.toHaveBeenCalled()
  })

  it('reports once when another server took the lock meanwhile', async () => {
    const onTaken = vi.fn()
    const lock = await acquire(pool(), { key: 'k', onTaken })
    // 기다리던 서버가 끊기는 순간 잡는다.
    await asAdmin(server.url, async (other) => {
      const waiting = other.query("SELECT pg_advisory_lock(hashtextextended('k', 0))")
      await vi.waitFor(async () => {
        const { rows } = await asAdmin(server.url, (a) => a.query("SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"))
        expect(rows).toHaveLength(1)
      })
      await cut()
      await waiting
      await vi.waitFor(() => expect(onTaken).toHaveBeenCalledOnce(), 5_000)
      expect(lock.held).toBe(false)
      await new Promise((resolve) => setTimeout(resolve, 1_200))
      expect(onTaken).toHaveBeenCalledOnce()
    })
    await vi.waitFor(() => expect(lock.held).toBe(true), 5_000)
  }, 20_000)

  it('notices a server that stops answering', async () => {
    const proxy = await startStallingProxy(server.url)
    const onLost = vi.fn()
    const lock = await acquire(pool(proxy.url), { key: 'stalled', onLost })
    proxy.stall()
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledOnce(), 15_000)
    expect(lock.held).toBe(false)
    await lock.release()
    await proxy.close()
  }, 30_000)

  it('needs a pool with room for other work', async () => {
    await expect(acquireServerLock(pool(server.url, 1), { key: 'k' })).rejects.toThrow(TypeError)
  })
})
