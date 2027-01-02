import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createDb, withSystemClient, withTenant, withTenantClient } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { startPostgres } from '@sillplate/testing'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Auth, PreviousLogin } from '../src/auth.ts'
import * as store from '../src/store.ts'
import { SoftwarePasskey } from './authenticator.ts'
import {
  completedAuth,
  jar,
  PASSWORD,
  PUBLIC_URL,
  rolesDatabase,
  SECOND_FACTOR,
  secondFactorAuth,
  silentAuth,
  singleDatabase,
} from './helpers.ts'
import type { TestDb } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let open: { close(): Promise<unknown> }[] = []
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

const org = randomUUID()
const NEW_PASSWORD = 'another long passphrase'

/**
 * 조직별 표(`page`)와, 옛 로그인의 표(`person`)가 있는 서비스. 저장은 세션을 붙들고 조직으로 좁힌 뒤 사람의 줄을 `FOR SHARE`로 다시 본다.
 * 잠그는 차례가 어긋나면 비밀번호 변경과 서로 기다린다.
 */
async function service(create: (url: string) => Promise<TestDb> = rolesDatabase) {
  const db = await create(server.url)
  open.push(db)
  await db.owner.pool.query(`
    CREATE TABLE public.person (id uuid PRIMARY KEY, hash text);
    CREATE TABLE public.page (id bigserial PRIMARY KEY, org_id uuid NOT NULL, session_id uuid NOT NULL,
      author uuid REFERENCES core."user" (id));
    SELECT core.enable_tenant_rls('public.page')`)
  const mode = (await db.owner.pool.query('SELECT mode FROM core.db_mode')).rows[0].mode as 'roles' | 'single'
  if (mode === 'roles') {
    const login = new URL(db.url).username
    await db.owner.pool.query(`
      GRANT SELECT, INSERT, UPDATE ON public.person TO "${login}", app_user;
      GRANT SELECT, INSERT ON public.page TO app_user; GRANT SELECT ON public.page TO app_system; GRANT USAGE ON SEQUENCE public.page_id_seq TO app_user`)
  }
  const previous: PreviousLogin = {
    savePassword: (client, { userId, hash }) => client.query('UPDATE public.person SET hash = $2 WHERE id = $1', [userId, hash]),
  }
  // 동시에 도는 것이 서로의 연결을 기다리지 않게 넉넉히 둔다. 여기서 보는 것은 줄의 잠금이다.
  const wide = createDb({ DATABASE_URL: db.url, DATABASE_POOL_MAX: 20 }, { onError: () => undefined })
  open.unshift(wide)
  return { db, wide: wide as DbHandle, mode, previous }
}
type Service = Awaited<ReturnType<typeof service>>

const addPerson = ({ db }: Service, id: string) => db.owner.pool.query('INSERT INTO public.person (id, hash) VALUES ($1, $2)', [id, 'old'])
const idOf = async (auth: Auth, cookie: string) => (await auth.authenticate({ method: 'GET', path: '/', headers: { cookie } })).value!.id
const pages = ({ wide, mode }: Service, sessionId: string) =>
  withSystemClient(
    wide.pool,
    async (c) => (await c.query('SELECT count(*)::int AS n FROM public.page WHERE session_id = $1', [sessionId])).rows[0].n as number,
    mode,
  )

const ended = new Error('the session ended')
type Save = { sessionId: string; author: string; during?: (client: pg.PoolClient) => Promise<unknown> }
/** 서비스의 저장. 세션이 끝났으면 `ended`로 되돌린다. */
const save = ({ wide, mode }: Service, auth: Auth, { sessionId, author, during }: Save) =>
  withTenantClient(
    wide.pool,
    org,
    async (client) => {
      await during?.(client)
      await client.query('SELECT FROM public.person WHERE id = $1 FOR SHARE', [author])
      await client.query('INSERT INTO public.page (org_id, session_id, author) VALUES ($1, $2, $3)', [org, sessionId, author])
    },
    mode,
    {
      before: async (client) => {
        if (!(await auth.holdSession(client, sessionId))) throw ended
      },
    },
  )

/** 잠금을 기다리는 문장이 `n`개가 될 때까지. */
async function waiting({ db }: Service, n: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const { rows } = await db.owner.pool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    )
    if (rows[0].n >= n) return
    await sleep(10)
  }
  throw new Error(`잠금을 기다리는 문장이 ${n}개가 되지 않았습니다.`)
}

/** 세션을 붙든 채 멈춘 저장. `go`를 부르면 사람의 줄을 잠그고 끝낸다. */
function pausedSave(s: Service, auth: Auth, who: Omit<Save, 'during'>) {
  const held = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  const done = save(s, auth, { ...who, during: () => (held.resolve(), go.promise) })
  done.catch(() => undefined)
  return { held: Promise.race([held.promise, done]), go: go.resolve, done }
}

describe.each([
  ['roles', rolesDatabase],
  ['single', singleDatabase],
] as const)('holdSession, %s mode', (_, create) => {
  it('holds a live session from a Kysely and a pg transaction, and the org still cannot read sessions', async () => {
    const s = await service(create)
    const { auth, cookie, done } = await completedAuth(s.db)
    const sessionId = await idOf(auth, cookie)
    await save(s, auth, { sessionId, author: done.body.user.id })
    expect(await pages(s, sessionId)).toBe(1)

    const seen: boolean[] = []
    await withTenant(s.wide.db, org, async () => undefined, s.mode, {
      before: async (client) => void seen.push(await auth.holdSession(client, sessionId), await auth.holdSession(client, randomUUID())),
    })
    expect(seen).toEqual([true, false])

    if (s.mode === 'roles') {
      const peek = (client: pg.PoolClient) => client.query('SELECT FROM core.session')
      await expect(save(s, auth, { sessionId, author: done.body.user.id, during: peek })).rejects.toThrow(/permission denied/)
    }
  })
})

describe('holdSession agrees with an ordinary request', () => {
  const answers = async (s: Service, auth: Auth, sessionId: string, cookie: string) => {
    const client = await s.wide.pool.connect()
    try {
      const request = { method: 'GET', path: '/', headers: { cookie } }
      return [await auth.holdSession(client, sessionId), (await auth.peekSession(request)) !== null]
    } finally {
      client.release()
    }
  }

  it('when the session expired, by the clock of that moment and not of BEGIN', async () => {
    const s = await service()
    const { auth, cookie } = await completedAuth(s.db)
    const sessionId = await idOf(auth, cookie)
    const client = await s.wide.pool.connect()
    try {
      await client.query('BEGIN')
      await s.db.owner.pool.query("UPDATE core.session SET expires_at = clock_timestamp() + interval '300 milliseconds'")
      expect(await auth.holdSession(client, sessionId)).toBe(true)
      await sleep(400)
      expect(await auth.holdSession(client, sessionId)).toBe(false)
      await client.query('COMMIT')
    } finally {
      client.release()
    }
    expect(await answers(s, auth, sessionId, cookie)).toEqual([false, false])
  })

  it('when the session ended, and for anything that is not a session', async () => {
    const s = await service()
    const { auth, cookie, done } = await completedAuth(s.db)
    const sessionId = await idOf(auth, cookie)
    await auth.endSessions(done.body.user.id) // 계정을 막은 서비스가 부른다.
    expect(await answers(s, auth, sessionId, cookie)).toEqual([false, false])
    expect(await answers(s, auth, 'not a uuid', cookie)).toEqual([false, false])
  })

  it('when the server now requires a second factor, without waiting for the remembered policy', async () => {
    const s = await service()
    const { auth, cookie } = await completedAuth(s.db, { secondFactor: SECOND_FACTOR })
    const sessionId = await idOf(auth, cookie)
    // 명령은 약한 세션을 지운다. 지우기 전에 만들어지고 있던 세션까지 본다.
    await s.db.owner.pool.query("UPDATE core.instance SET sign_in_policy = 'password_and_second_factor'")
    const client = await s.wide.pool.connect()
    expect(await auth.holdSession(client, sessionId)).toBe(false)
    client.release()
  })

  it('when the account turned on a second factor that this session never passed', async () => {
    const s = await service()
    const { auth, cookie } = await secondFactorAuth(s.db)
    const sessionId = await idOf(auth, cookie)
    expect(await answers(s, auth, sessionId, cookie)).toEqual([true, true])
    await s.db.owner.pool.query('UPDATE core.session SET second_factor = false') // 앞 버전이 비밀번호만으로 만든 세션과 같다.
    expect(await answers(s, auth, sessionId, cookie)).toEqual([false, false])
  })
})

describe('a save that holds its session', () => {
  it('makes signing out wait for the commit, and no save of that session commits afterwards', async () => {
    const s = await service()
    const { auth, call, cookie, done } = await completedAuth(s.db)
    const sessionId = await idOf(auth, cookie)
    const author = done.body.user.id
    const slow = pausedSave(s, auth, { sessionId, author })
    await slow.held
    const order: string[] = []
    const out = call.post('/api/auth/sign-out', {}, { cookie }).then((reply) => (order.push('signed out'), reply))
    await waiting(s, 1)
    slow.go()
    await slow.done.then(() => order.push('saved'))
    expect((await out).status).toBe(204)
    expect(order).toEqual(['saved', 'signed out'])
    await expect(save(s, auth, { sessionId, author })).rejects.toBe(ended)
    expect(await pages(s, sessionId)).toBe(1)
  })

  it('does not deadlock with a password change that writes the same person', async () => {
    const s = await service()
    const { auth, call, cookie, done } = await completedAuth(s.db, { previous: s.previous })
    const author = done.body.user.id
    await addPerson(s, author)
    const second = jar((await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })).cookies)
    const sessionId = await idOf(auth, second)
    const slow = pausedSave(s, auth, { sessionId, author })
    await slow.held
    // 다른 브라우저에서 비밀번호를 바꾼다. 저장하던 세션도 끊는 일이다.
    const change = call.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })
    await waiting(s, 1)
    slow.go()
    await slow.done
    expect((await change).status).toBe(204)
    expect(await pages(s, sessionId)).toBe(1)
    await expect(save(s, auth, { sessionId, author })).rejects.toBe(ended)
  })

  it('does not deadlock with a password change that had locked the sessions just before this one was made', async () => {
    const s = await service()
    const { auth, call, cookie, done } = await completedAuth(s.db, { previous: s.previous, secondFactor: SECOND_FACTOR })
    const author = done.body.user.id
    await addPerson(s, author)
    const key = new SoftwarePasskey(PUBLIC_URL)
    const adding = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    await call.post('/api/auth/passkeys', { state: adding.state, response: key.register(adding.options), name: 'Mac' }, { cookie })
    const holder = await s.db.owner.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT FROM core."user" WHERE id = $1 FOR SHARE', [author])
      const change = call.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })
      await waiting(s, 1)
      const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options', {})).body
      const fresh = await call.post('/api/auth/passkeys/sign-in', { state, response: key.signIn(options) })
      const sessionId = await idOf(auth, jar(fresh.cookies))
      const slow = pausedSave(s, auth, { sessionId, author })
      await slow.held
      await holder.query('COMMIT')
      await waiting(s, 1)
      slow.go()
      await slow.done
      expect((await change).status).toBe(204)
      await expect(save(s, auth, { sessionId, author })).rejects.toBe(ended)
    } finally {
      holder.release()
    }
  })

  it('does not deadlock with turning a second factor on or off, requiring it, or a recovery', async () => {
    const s = await service()
    const { auth, call, cookie, code, done } = await secondFactorAuth(s.db, { previous: s.previous })
    const author = done.body.user.id
    await addPerson(s, author)
    const signIn = async (password = PASSWORD) => {
      const step = await call.post('/api/auth/sign-in', { login: 'owner.one', password })
      return jar((await call.post('/api/auth/sign-in/second-factor', { code: code() }, { cookie: jar(step.cookies) })).cookies)
    }
    /** 저장이 세션을 쥔 사이에 `work`가 그 세션을 끊으려 기다리게 한 뒤, 저장이 계정을 가리키는 줄을 넣는다. */
    const against = async (sessionCookie: string, work: () => Promise<unknown>) => {
      const sessionId = await idOf(auth, sessionCookie)
      const slow = pausedSave(s, auth, { sessionId, author })
      await slow.held
      const other = work()
      await waiting(s, 1)
      slow.go()
      await slow.done
      await other
      await expect(save(s, auth, { sessionId, author })).rejects.toBe(ended)
    }
    const fine = async (reply: ReturnType<typeof call.post>) => expect((await reply).status).toBeLessThan(300)

    await against(await signIn(), () => fine(call.post('/api/auth/totp/remove', {}, { cookie })))
    const weak = jar((await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })).cookies)
    await against(weak, () => {
      const command = silentAuth(s.db, { secondFactor: SECOND_FACTOR, previous: s.previous })
      return command.setSignInPolicy('password_and_second_factor').then(() => command.setSignInPolicy('password'))
    })
    const lost = jar((await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })).cookies)
    const { key } = await auth.createRecoveryLink('owner.one', { resetSecondFactor: true })
    await against(lost, () => fine(call.post('/api/auth/recover', { key, password: NEW_PASSWORD })))
  })

  /** 조직으로 좁히지 않는 쓰기. 세션을 붙든 뒤 계정의 줄까지 잠근다. `work`는 그 세션을 끊으려 기다린다. */
  const lockingTheAccount = async (s: Service, auth: Auth, held: { sessionId: string; userId: string }, work: () => Promise<unknown>) => {
    const client = await s.wide.pool.connect()
    try {
      await client.query('BEGIN')
      expect(await auth.holdSession(client, held.sessionId)).toBe(true)
      const other = work()
      await waiting(s, 1)
      await client.query('SELECT FROM core."user" WHERE id = $1 FOR SHARE', [held.userId])
      await client.query('COMMIT')
      await other
      expect(await auth.holdSession(client, held.sessionId)).toBe(false)
    } finally {
      client.release()
    }
  }

  it('may lock the account as well, while the password changes, is recovered, or the sessions are ended elsewhere', async () => {
    const s = await service()
    const { auth, call, cookie, done } = await completedAuth(s.db)
    const userId = done.body.user.id
    const elsewhere = async (password: string) => {
      const reply = await call.post('/api/auth/sign-in', { login: 'owner.one', password })
      return { userId, sessionId: await idOf(auth, jar(reply.cookies)) }
    }
    await lockingTheAccount(s, auth, await elsewhere(PASSWORD), async () => {
      const passwords = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }
      expect((await call.post('/api/auth/change-password', passwords, { cookie })).status).toBe(204)
    })
    await lockingTheAccount(s, auth, await elsewhere(NEW_PASSWORD), () => auth.endSessions(userId))
    const { key } = await auth.createRecoveryLink('owner.one')
    await lockingTheAccount(s, auth, await elsewhere(NEW_PASSWORD), async () => {
      expect((await call.post('/api/auth/recover', { key, password: PASSWORD })).status).toBe(204)
    })
  })

  it('may lock the account as well, while a second factor is added or removed elsewhere', async () => {
    const s = await service()
    const { auth, call, cookie, clock, done } = await secondFactorAuth(s.db)
    const userId = done.body.user.id
    const weak = async () => {
      const reply = await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })
      return { userId, sessionId: await idOf(auth, jar(reply.cookies)) }
    }
    const strong = async () => {
      const { rows } = await s.db.owner.pool.query(
        `INSERT INTO core.session (id, user_id, token, expires_at, second_factor) VALUES ($1, $2, $3, now() + interval '1 day', true) RETURNING id`,
        [randomUUID(), userId, randomUUID()],
      )
      return { userId, sessionId: rows[0].id as string }
    }
    await lockingTheAccount(s, auth, await strong(), async () => {
      expect((await call.post('/api/auth/totp/remove', {}, { cookie })).status).toBe(204)
    })
    await lockingTheAccount(s, auth, await weak(), async () => {
      const { secret, state } = (await call.post('/api/auth/totp/setup', {}, { cookie })).body
      expect((await call.post('/api/auth/totp', { state, code: clock.next(secret) }, { cookie })).status).toBe(200)
    })
  })

  it('may lock the account as well, while the server starts to require a second factor of somebody with only a passkey', async () => {
    const s = await service()
    const { auth, cookie, done } = await completedAuth(s.db, { secondFactor: SECOND_FACTOR })
    const userId = done.body.user.id
    await s.db.owner.pool.query(
      `INSERT INTO core.passkey (id, user_id, credential_id, public_key, counter, rp_id, name) VALUES ($1, $2, 'c', '', 0, $3, 'Mac')`,
      [randomUUID(), userId, new URL(PUBLIC_URL).hostname],
    )
    await lockingTheAccount(s, auth, { userId, sessionId: await idOf(auth, cookie) }, async () => {
      const { accounts } = await silentAuth(s.db, { secondFactor: SECOND_FACTOR }).setSignInPolicy('password_and_second_factor')
      expect(accounts).toMatchObject([{ secondFactor: true }])
    })
  })

  it('does not wait to add a row that points at the account while its second factor is being changed', async () => {
    const s = await service()
    const { done } = await completedAuth(s.db)
    await store.inTransaction(s.db.pool, async (client) => {
      await store.findById(client, done.body.user.id, { lock: true })
      await s.db.owner.pool.query(
        `SET lock_timeout = '500ms'; INSERT INTO public.page (org_id, session_id, author) VALUES ('${org}', '${org}', '${done.body.user.id}'); RESET lock_timeout`,
      )
    })
  })
})

describe('saves, sign-outs, password changes and removals at random', () => {
  it('never deadlock, and nothing is saved under a session after its end was answered', async () => {
    const s = await service()
    const { auth, call } = await completedAuth(s.db, { previous: s.previous })
    const PEOPLE = 4
    const people = await Promise.all(
      Array.from({ length: PEOPLE }, async (_, i) => {
        const client = await s.db.pool.connect()
        await client.query('BEGIN')
        const made = await auth.createAccount(client, { username: `person-${i}`, password: PASSWORD })
        await client.query('COMMIT')
        client.release()
        await addPerson(s, made.id)
        return { id: made.id, username: made.username, password: PASSWORD }
      }),
    )
    const until = Date.now() + 6000
    const final = new Map<string, number>()
    let saved = 0
    let refused = 0
    const failures: unknown[] = []
    const count = { signOut: 0, change: 0, remove: 0 }
    let address = 0

    const worker = async (person: (typeof people)[number], n: number) => {
      while (Date.now() < until) {
        const remoteAddress = `198.51.100.${(address++ % 250) + 1}`
        const reply = await call.post('/api/auth/sign-in', { login: person.username, password: person.password }, { remoteAddress })
        if (reply.status !== 200) continue // 그사이 비밀번호가 바뀌었다.
        const cookie = jar(reply.cookies)
        const sessionId = await idOf(auth, cookie).catch(() => null)
        if (!sessionId) continue
        const saves = Array.from({ length: 4 }, () =>
          save(s, auth, { sessionId, author: person.id, during: () => sleep(Math.random() * 15) }).then(
            () => void saved++,
            (e) => void (e === ended ? refused++ : failures.push(e)),
          ),
        )
        await sleep(Math.random() * 10)
        const kind = Math.random()
        try {
          if (n === 0 && kind < 0.5) {
            const next = person.password === PASSWORD ? NEW_PASSWORD : PASSWORD
            const changed = await call.post(
              '/api/auth/change-password',
              { currentPassword: person.password, newPassword: next },
              { cookie },
            )
            if (changed.status === 204) {
              person.password = next
              count.change++
            }
          } else if (kind < 0.75) {
            if ((await call.post('/api/auth/sign-out', {}, { cookie })).status === 204) count.signOut++
            final.set(sessionId, await pages(s, sessionId))
          } else {
            await auth.endSessions(person.id)
            count.remove++
            final.set(sessionId, await pages(s, sessionId))
          }
        } catch (e) {
          failures.push(e)
        }
        await Promise.all(saves)
      }
    }
    await Promise.all(people.flatMap((person) => [worker(person, 0), worker(person, 1), worker(person, 2)]))

    expect(failures).toEqual([])
    // 헛돌지 않았는지 본다.
    expect(saved).toBeGreaterThan(50)
    expect(refused).toBeGreaterThan(5)
    for (const n of Object.values(count)) expect(n).toBeGreaterThan(3)
    for (const [sessionId, n] of final) expect(await pages(s, sessionId)).toBe(n)
  })
})
