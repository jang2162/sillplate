import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { completedAuth, jar, PASSWORD, PUBLIC_URL, recordQueries, rolesDatabase } from './helpers.ts'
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

const CHECK = '/api/auth/recover/check'
const RECOVER = '/api/auth/recover'
const SIGN_IN = '/api/auth/sign-in'
const SESSION = '/api/auth/session'
const password = 'a brand new passphrase'
const WRONG = '00000-00000-00000-00000'

describe('the recovery link', () => {
  it('sets a new password once and ends every session of that person only', async () => {
    const db = await database()
    const { auth, call, cookie, events } = await completedAuth(db)
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const colleague = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)
    const queries = recordQueries()
    const { url, key } = await auth.createRecoveryLink('Owner.One')
    expect(url).toBe(`${PUBLIC_URL}/recover#${key}`)
    const checked = await call.post(CHECK, { key: key.toLowerCase() })
    expect(checked).toMatchObject({ status: 200, headers: { 'Cache-Control': 'no-store' }, body: { username: 'owner.one' } })
    expect(Date.parse(checked.body.expiresAt) - Date.now()).toBeGreaterThan(23 * 3_600_000)
    expect((await call.post(RECOVER, { key, password: 'short' })).body.errors).toMatchObject([{ path: 'password', code: 'too_short' }])

    const done = await call.post(RECOVER, { key, password })
    expect(done).toMatchObject({ status: 204, body: undefined })
    // 로그인시키지 않는다. 2차 인증을 건너뛰는 길이 된다.
    expect(done.cookies.join()).not.toContain('session_token')
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect((await call.get(SESSION, { cookie: colleague })).status).toBe(200)
    expect((await call.post(SIGN_IN, { login: 'owner.one', password: PASSWORD })).status).toBe(401)
    expect((await call.post(SIGN_IN, { login: 'owner.one', password })).status).toBe(200)
    for (const path of [CHECK, RECOVER])
      expect(await call.post(path, { key, password })).toMatchObject({ status: 401, body: { reason: 'recovery_key_invalid' } })

    const rows = (await db.pool.query('SELECT l::text FROM core.one_time_link l')).rows
    const everything = JSON.stringify([events, queries(), rows, checked.body])
    for (const form of [key, key.replaceAll('-', ''), password]) expect(everything).not.toContain(form)
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['auth.recovery_link_created', 'auth.account_recovered']))
  })

  it('stops after 24 hours, and a newer link replaces it', async () => {
    const db = await database()
    const { auth, call } = await completedAuth(db)
    const first = await auth.createRecoveryLink('owner.one')
    const second = await auth.createRecoveryLink('owner.one')
    expect((await call.post(CHECK, { key: first.key })).status).toBe(401)
    expect((await call.post(CHECK, { key: second.key })).status).toBe(200)
    await db.pool.query("UPDATE core.one_time_link SET expires_at = now() - interval '1 second'")
    for (const path of [CHECK, RECOVER]) expect((await call.post(path, { key: second.key, password })).status).toBe(401)
  })

  it('works for one of two people who use it at once', async () => {
    const { auth, call } = await completedAuth(await database())
    const { key } = await auth.createRecoveryLink('owner.one')
    const all = await Promise.all(
      ['first passphrase one', 'second passphrase two', 'third passphrase three'].map((p) => call.post(RECOVER, { key, password: p })),
    )
    expect(all.map((r) => r.status).sort()).toEqual([204, 401, 401])
  })

  it('works while outsiders have used up every limit, and lets the owner back in', async () => {
    const { auth, call } = await completedAuth(await database())
    const PROXY = { remoteAddress: '172.18.0.5' }
    const wrong = { login: 'owner.one', password: 'wrong wrong wrong' }
    await Promise.all(Array.from({ length: 30 }, () => call.post(SIGN_IN, wrong, PROXY)))
    await Promise.all(Array.from({ length: 130 }, () => call.post(CHECK, { key: WRONG }, PROXY)))
    expect((await call.post(SIGN_IN, { login: 'owner.one', password: PASSWORD }, PROXY)).status).toBe(429)
    expect((await call.post(CHECK, { key: WRONG }, PROXY)).status).toBe(429)

    const { key } = await auth.createRecoveryLink('owner.one')
    const done = await call.post(RECOVER, { key, password }, PROXY)
    expect(done.status).toBe(204)
    // 처음 쓰는 브라우저도 복구를 마치면 남의 실패에 막히지 않는다.
    expect((await call.post(SIGN_IN, { login: 'owner.one', password }, { ...PROXY, cookie: jar(done.cookies) })).status).toBe(200)
  })

  it('refuses http and other sites', async () => {
    const { auth, call } = await completedAuth(await database())
    const { key } = await auth.createRecoveryLink('owner.one')
    expect((await call.post(RECOVER, { key, password }, { headers: { origin: 'http://stamp.example.com' } })).body.reason).toBe(
      'https_required',
    )
    expect((await call.post(RECOVER, { key, password }, { headers: { origin: 'https://evil.example' } })).body.reason).toBe('cross_origin')
  })

  it('is not made for an unknown account', async () => {
    const { auth } = await completedAuth(await database())
    await expect(auth.createRecoveryLink('nobody')).rejects.toThrow('nobody')
  })
})
