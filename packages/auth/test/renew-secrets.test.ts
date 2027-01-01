import { createSecretBox, parseKeyring } from '@sillplate/config'
import { startPostgres } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Auth } from '../src/auth.ts'
import { parseAuthCommand, runAuthCommand } from '../src/cli.ts'
import { completedAuth, jar, PASSWORD, rolesDatabase, secondFactorAuth, silentAuth } from './helpers.ts'
import type { TestDb } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let open: TestDb[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const db of open) await db.close()
  open = []
})
afterAll(async () => {
  await server?.stop()
})

async function database(): Promise<TestDb> {
  const db = await rolesDatabase(server.url)
  open.push(db)
  return db
}

const key = (id: string, byte: number) => `${id}:${Buffer.alloc(32, byte).toString('base64')}`
const K1 = key('k1', 7) // `SECOND_FACTOR`와 같은 키
const K2 = key('k2', 8)
const keys = (...ring: string[]) => ({ secondFactor: { encryptionKeys: ring.join(',') } })

const sealedWith = async (db: TestDb) =>
  (await db.owner.pool.query(`SELECT split_part(secret, ':', 2) AS key, count(*)::int AS n FROM core.totp GROUP BY 1 ORDER BY 1`)).rows.map(
    ({ key, n }) => `${key}×${n}`,
  )

/** `n`명이 더 인증 앱을 등록한 것과 같은 줄. */
async function enrolled(db: TestDb, auth: Auth, n: number, ring = K1) {
  const box = createSecretBox(parseKeyring(ring))
  for (let i = 1; i <= n; i++) {
    await auth.createAdmin({ username: `member-${i}`, password: PASSWORD })
    await db.owner.pool.query(`INSERT INTO core.totp (user_id, secret, last_step) SELECT id, '', 0 FROM core."user" WHERE username = $1`, [
      `member-${i}`,
    ])
    const { id } = (await db.owner.pool.query(`SELECT id FROM core."user" WHERE username = $1`, [`member-${i}`])).rows[0]
    await db.owner.pool.query('UPDATE core.totp SET secret = $2 WHERE user_id = $1', [id, box.encrypt('c2VjcmV0', `totp:${id}`)])
  }
}

async function run(auth: Auth) {
  const out: string[] = []
  const err: string[] = []
  const exitCode = await runAuthCommand(auth, { name: 'secrets renew' }, { out: (l) => out.push(l), err: (l) => err.push(l) })
  return { exitCode, out: out.join('\n'), err: err.join('\n') }
}

describe('renewSecrets', () => {
  it('locks every authenticator app with the first key, so the old key can go', async () => {
    const db = await database()
    const { call, code } = await secondFactorAuth(db)
    expect(await sealedWith(db)).toEqual(['k1×1'])
    const turning = silentAuth(db, keys(K2, K1))
    expect(await turning.renewSecrets()).toEqual({ primaryKey: 'k2', renewed: 1, left: {}, unreadable: [] })
    expect(await sealedWith(db)).toEqual(['k2×1'])
    expect(await turning.renewSecrets()).toEqual({ primaryKey: 'k2', renewed: 0, left: {}, unreadable: [] })

    const { auth } = await completedOn(db, K2) // 옛 키를 뺀 서버
    const step = await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })
    const route = auth.routes.find((r) => r.path === '/api/auth/sign-in/second-factor')!
    const reply = await route.handle({
      method: 'POST',
      path: route.path,
      headers: { cookie: jar(step.cookies), origin: 'https://stamp.example.com' },
      body: { code: code() },
      remoteAddress: '203.0.113.9',
    })
    expect(reply.status).toBe(200)
  })

  it('can be run again after it was cut off in the middle', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await enrolled(db, auth, 5)
    const turning = silentAuth(db, keys(K2, K1))
    const real = pg.Pool.prototype.query
    let updates = 0
    const spy = vi.spyOn(pg.Pool.prototype, 'query').mockImplementation(function (this: pg.Pool, ...args: unknown[]) {
      if (String(args[0]).startsWith('UPDATE core.totp') && ++updates === 3)
        return Promise.reject(new Error('the connection was lost')) as never
      return Reflect.apply(real, this, args) as never
    } as never)
    onTestFinished(() => spy.mockRestore())
    await expect(turning.renewSecrets()).rejects.toThrow('the connection was lost')
    spy.mockRestore()
    expect(await sealedWith(db)).toEqual(['k1×3', 'k2×2']) // 한 것은 남고, 두 키가 모두 있으니 로그인도 된다.
    expect(await turning.renewSecrets()).toMatchObject({ renewed: 3, left: {} })
    expect(await sealedWith(db)).toEqual(['k2×5'])
  })

  it('does not overwrite an app that was registered meanwhile', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await enrolled(db, auth, 1)
    const turning = silentAuth(db, keys(K2, K1))
    const newer = createSecretBox(parseKeyring(K1)) // 아직 옛 설정으로 도는 다른 서버
    const { id } = (await db.owner.pool.query('SELECT user_id AS id FROM core.totp')).rows[0]
    const real = pg.Pool.prototype.query
    let changed = false
    const spy = vi.spyOn(pg.Pool.prototype, 'query').mockImplementation(async function (this: pg.Pool, ...args: unknown[]) {
      if (!changed && String(args[0]).startsWith('UPDATE core.totp')) {
        changed = true // 명령이 읽은 뒤, 쓰기 바로 앞에 그 사람이 새로 등록했다.
        await Reflect.apply(real, db.owner.pool, ['UPDATE core.totp SET secret = $1', [newer.encrypt('bmV3ZXI=', `totp:${id}`)]])
      }
      return Reflect.apply(real, this, args)
    } as never)
    onTestFinished(() => spy.mockRestore())
    const report = await turning.renewSecrets()
    spy.mockRestore()
    expect(report).toMatchObject({ renewed: 1, left: {} })
    const { user_id, secret } = (await db.owner.pool.query('SELECT user_id, secret FROM core.totp')).rows[0]
    expect(createSecretBox(parseKeyring(K2)).decrypt(secret, `totp:${user_id}`)).toBe('bmV3ZXI=')
  })

  it('names what it cannot read and the key that is missing', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await enrolled(db, auth, 2)
    const box = createSecretBox(parseKeyring(key('k0', 1)))
    const { id } = (await db.owner.pool.query(`SELECT id FROM core."user" WHERE username = 'member-2'`)).rows[0]
    await db.owner.pool.query('UPDATE core.totp SET secret = $2 WHERE user_id = $1', [id, box.encrypt('c2VjcmV0', `totp:${id}`)])
    expect(await silentAuth(db, keys(K2, K1)).renewSecrets()).toEqual({
      primaryKey: 'k2',
      renewed: 1,
      left: { k0: 1 },
      unreadable: [{ username: 'member-2', key: 'k0' }],
    })
  })
})

describe('secrets renew', () => {
  it('is a command without arguments', () => {
    expect(parseAuthCommand(['secrets', 'renew'])).toEqual({ name: 'secrets renew' })
    for (const args of [['secrets'], ['secrets', 'renew', 'k1'], ['secrets', 'renew', '--force'], ['secrets', 'list']])
      expect(parseAuthCommand(args)).toBeNull()
  })

  it('says when the old key can go', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await enrolled(db, auth, 2)
    const first = await run(silentAuth(db, keys(K2, K1)))
    expect(first).toEqual({
      exitCode: 0,
      out: '인증 앱 2개를 첫 키(k2)로 다시 암호화했습니다.\n로그인에는 이제 옛 키가 필요 없습니다.',
      err: '',
    })
    expect(await run(silentAuth(db, { ...keys(K2, K1), language: 'en' }))).toEqual({
      exitCode: 0,
      out: 'Every authenticator app already uses the first key (k2).\nSigning in no longer needs the old keys.',
      err: '',
    })
  })

  it('fails and counts what still needs an old key', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await enrolled(db, auth, 3)
    const early = await run(silentAuth(db, keys(K2))) // 옛 키를 너무 일찍 뺐다.
    expect(early.exitCode).toBe(1)
    expect(early.out).toBe('')
    expect(early.err).toContain('k1: 3개')
    expect(early.err).toContain('member-1, member-2, member-3')
    expect(early.err).toContain('SECRET_ENCRYPTION_KEYS')
    expect(await sealedWith(db)).toEqual(['k1×3'])
    expect((await run(silentAuth(db, keys(K2, K1)))).exitCode).toBe(0)
  })

  it('explains itself where the service keeps no such secret', async () => {
    const { auth } = await completedAuth(await database())
    expect(await run(auth)).toEqual({ exitCode: 1, out: '', err: '이 서비스는 2단계 인증을 쓰지 않아 다시 암호화할 값이 없습니다.' })
  })
})

async function completedOn(db: TestDb, ring: string) {
  return { auth: silentAuth(db, keys(ring)) }
}
