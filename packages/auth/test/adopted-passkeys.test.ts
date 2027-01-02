import { randomBytes, randomUUID } from 'node:crypto'
import { verifyRegistrationResponse } from '@simplewebauthn/server'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adoptAccounts } from '../src/adopt.ts'
import type { AdoptedAccount, AdoptedPasskey } from '../src/adopt.ts'
import { SoftwarePasskey } from './authenticator.ts'
import type { Tampering } from './authenticator.ts'
import { jar, PUBLIC_URL, rolesDatabase, SECOND_FACTOR, startAuth } from './helpers.ts'
import type { Reply, TestAuth, TestDb } from './helpers.ts'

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

const HOST = new URL(PUBLIC_URL).hostname
/** 사람마다 무작위 글자를 `user.id`로 주던 옛 앱. 등록할 때 지문이나 PIN을 요구하지 않았다. */
async function oldRegistration(userHandle = randomBytes(16).toString('base64url'), name = '옛 맥북') {
  const key = new SoftwarePasskey(PUBLIC_URL)
  const challenge = randomBytes(32).toString('base64url')
  const { registrationInfo } = await verifyRegistrationResponse({
    response: key.register({ challenge, rp: { id: HOST }, user: { id: userHandle } }) as never,
    expectedChallenge: challenge,
    expectedOrigin: PUBLIC_URL,
    expectedRPID: HOST,
    requireUserVerification: false,
  })
  const { id, publicKey, counter, transports } = registrationInfo!.credential
  const stored: AdoptedPasskey = {
    credentialId: id,
    publicKey: Buffer.from(publicKey).toString('base64url'),
    counter,
    transports,
    userHandle,
    rpId: HOST,
    name,
    createdAt: new Date('2025-03-01T00:00:00Z'),
  }
  return { key, userHandle, stored }
}
type Old = Awaited<ReturnType<typeof oldRegistration>>

const person = (username: string, passkeys: AdoptedPasskey[]): AdoptedAccount => ({
  id: randomUUID(),
  username,
  role: 'admin',
  passwordHash: null,
  passkeys,
})

async function adopted(accounts: AdoptedAccount[], db?: TestDb) {
  if (!db) open.push((db = await rolesDatabase(server.url)))
  const adoption: string[] = []
  await adoptAccounts(db.owner.pool, { accounts, onWarning: (message) => adoption.push(message) })
  return { db, adoption, ...(await startAuth(db, { secondFactor: SECOND_FACTOR })) }
}

async function signIn(call: TestAuth['call'], key: SoftwarePasskey, t?: Tampering): Promise<Reply> {
  const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options')).body
  return call.post('/api/auth/passkeys/sign-in', { state, response: key.signIn(options, t) })
}
const raw = (handle: string) => Buffer.from(handle, 'base64url')
const refused = { status: 401, cookies: [], body: { reason: 'passkey_invalid' } }
const rows = async (db: TestDb) =>
  (
    await db.owner.pool.query(
      'SELECT p.id, p.name, p.created_at, u.username FROM core.passkey p JOIN core."user" u ON u.id = p.user_id ORDER BY 2',
    )
  ).rows

describe('a passkey registered with the previous version', () => {
  it('opens the account it belonged to, and does not turn a second factor on', async () => {
    const old = await oldRegistration()
    const { db, call, auth, events } = await adopted([person('mina', [old.stored])])
    const reply = await signIn(call, old.key)
    expect(reply).toMatchObject({ status: 200, body: { status: 'signed_in', user: { username: 'mina' } } })
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_succeeded', method: 'passkey' })
    const security = (await call.get('/api/auth/security', { cookie: jar(reply.cookies) })).body
    expect(security).toMatchObject({ enabled: false, passkeys: [{ name: '옛 맥북', createdAt: old.stored.createdAt }] })
    expect((await auth.publicConfig()).auth.methods).toEqual(['password', 'passkey'])
    // 보안 설정의 본인 확인에도 쓴다.
    await db.owner.pool.query('UPDATE core.session SET confirmed_at = NULL')
    const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options')).body
    const passkey = { state, response: old.key.signIn(options) }
    expect((await call.post('/api/auth/confirm', { passkey }, { cookie: jar(reply.cookies) })).status).toBe(204)
  })

  it('is refused with any other user handle, and without one', async () => {
    const [mina, jun] = [await oldRegistration(), await oldRegistration()]
    const account = person('mina', [mina.stored])
    const { call } = await adopted([account, person('jun', [jun.stored])])
    for (const userHandle of [raw(jun.userHandle), account.id, 'anything', '', null]) {
      expect(await signIn(call, mina.key, { userHandle })).toMatchObject(refused)
    }
    expect((await signIn(call, jun.key)).body.user.username).toBe('jun')
    expect((await signIn(call, mina.key)).body.user.username).toBe('mina')
  })

  it('still has to come from this address with a fingerprint or a PIN, and with its own signature', async () => {
    const [mina, jun] = [await oldRegistration(), await oldRegistration()]
    const { call } = await adopted([person('mina', [mina.stored]), person('jun', [jun.stored])])
    for (const t of [{ verified: false }, { origin: 'https://evil.example' }, { rpId: 'evil.example' }]) {
      expect(await signIn(call, mina.key, t)).toMatchObject(refused)
    }
    // 준의 기기로 서명하고 미나의 패스키라고 한다.
    const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options')).body
    const forged = { ...jun.key.signIn(options), id: mina.stored.credentialId, rawId: mina.stored.credentialId }
    forged.response.userHandle = mina.userHandle
    expect(await call.post('/api/auth/passkeys/sign-in', { state, response: forged })).toMatchObject(refused)
  })
})

describe('a passkey registered here', () => {
  it('gets an id of another kind, and never accepts a handle of the previous version', async () => {
    const old = await oldRegistration()
    const { db, call } = await adopted([person('mina', [old.stored])])
    const cookie = jar((await signIn(call, old.key)).cookies)
    const fresh = new SoftwarePasskey(PUBLIC_URL)
    const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    const reply = await call.post('/api/auth/passkeys', { state, response: fresh.register(options), name: 'A new one' }, { cookie })
    expect(reply.status).toBe(200)
    const kinds = (await rows(db)).map((row) => [row.name, row.id[14]])
    expect(kinds).toEqual([
      ['A new one', '7'],
      ['옛 맥북', '8'],
    ])
    expect(await signIn(call, fresh, { userHandle: raw(old.userHandle) })).toMatchObject(refused)
    expect((await signIn(call, fresh)).status).toBe(200)
  })
})

describe('adopting passkeys', () => {
  it('does not bring back one that was removed here, nor add one to an account that is already here', async () => {
    const [first, later] = [await oldRegistration(undefined, 'a'), await oldRegistration(undefined, 'b')]
    const mina = person('mina', [first.stored])
    const { db, call } = await adopted([mina])
    const cookie = jar((await signIn(call, first.key)).cookies)
    const { id } = (await call.get('/api/auth/security', { cookie })).body.passkeys[0]
    expect((await call.post('/api/auth/passkeys/remove', { id }, { cookie })).status).toBe(204)

    const again = await adopted([{ ...mina, passkeys: [first.stored, later.stored] }], db)
    expect(await rows(db)).toEqual([])
    expect(await signIn(again.call, first.key)).toMatchObject(refused)
  })

  it('leaves a passkey with the account that has it, and warns without printing the credential', async () => {
    const shared: Old = await oldRegistration()
    const { db, call, adoption } = await adopted([person('mina', [shared.stored]), person('jun', [shared.stored])])
    expect((await rows(db)).map((row) => row.username)).toEqual(['mina'])
    expect((await signIn(call, shared.key)).body.user.username).toBe('mina')
    expect(adoption).toHaveLength(1)
    expect(adoption[0]).toContain('jun')
    expect(adoption[0]).toContain('옛 맥북')
    expect(adoption[0]).not.toContain(shared.stored.credentialId)
  })

  it('refuses values that are not base64url before it writes anything', async () => {
    const { stored } = await oldRegistration()
    const db = await rolesDatabase(server.url)
    open.push(db)
    for (const broken of [{ userHandle: '' }, { userHandle: 'a b' }, { credentialId: 'a+b/' }, { publicKey: '' }]) {
      await expect(adoptAccounts(db.owner.pool, { accounts: [person('mina', [{ ...stored, ...broken }])] })).rejects.toThrow(TypeError)
    }
    expect((await db.owner.pool.query('SELECT FROM core."user"')).rowCount).toBe(0)
  })

  it('keeps one from another address but does not accept it here', async () => {
    const old = await oldRegistration()
    const { db, call, warnings } = await adopted([person('mina', [{ ...old.stored, rpId: 'old.example.com' }])])
    expect(await rows(db)).toHaveLength(1)
    expect(await signIn(call, old.key)).toMatchObject(refused)
    expect(warnings.join()).toContain(HOST)
  })
})
