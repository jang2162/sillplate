import { PassThrough } from 'node:stream'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { askNewPassword, authUsage, parseAuthCommand, runAuthCommand } from '../src/cli.ts'
import type { Auth } from '../src/auth.ts'
import { SoftwarePasskey } from './authenticator.ts'
import { completedAuth, PASSWORD, PUBLIC_URL, rolesDatabase, SECOND_FACTOR, secondFactorAuth, SETUP, startAuth } from './helpers.ts'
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

async function run(auth: Auth, args: string[], password = PASSWORD) {
  const out: string[] = []
  const err: string[] = []
  const command = parseAuthCommand(args)
  if (!command) throw new Error(`not a command: ${args.join(' ')}`)
  const code = await runAuthCommand(auth, command, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    askNewPassword: async () => password,
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('parseAuthCommand', () => {
  it('knows its commands and nothing else', () => {
    for (const args of [
      'setup key',
      'admin list',
      'admin reset-link',
      'admin reset-link owner',
      'admin reset-link --reset-2fa',
      'admin reset-link owner --reset-2fa',
      'admin reset-link --reset-2fa owner',
      'admin create owner',
      'admin create owner 우리팀',
      'admin grant owner',
      'admin sign-in-policy',
      'admin sign-in-policy password',
      'admin sign-in-policy password-and-second-factor',
    ]) {
      expect(parseAuthCommand(args.split(' ')), args).not.toBeNull()
    }
    for (const args of [
      '',
      'serve',
      'setup',
      'setup key x',
      'admin',
      'admin create',
      'admin grant',
      'admin list x',
      'admin drop owner',
      'admin reset-link a b',
      'admin reset-link owner --reset-2f',
      'admin reset-link --reset-2fa a b',
      'admin grant owner --reset-2fa',
      'admin sign-in-policy password_and_second_factor',
      'admin sign-in-policy required',
      'admin sign-in-policy password x',
      'admin create --reset-2fa owner',
      'setup key --reset-2fa',
    ]) {
      expect(parseAuthCommand(args.split(' ')), args).toBeNull()
    }
    const usage = authUsage.join('\n')
    for (const command of ['setup key', 'admin create', 'admin list', 'admin grant', 'admin reset-link', 'admin sign-in-policy'])
      expect(usage).toContain(`  ${command} `)
  })
})

describe('commands', () => {
  it('setup key prints a working key until the setup is done', async () => {
    const { auth, call } = await startAuth(await database())
    const printed = await run(auth, ['setup', 'key'])
    expect(printed.code).toBe(0)
    const key = /#([0-9A-Z-]{23})$/m.exec(printed.out)![1]!
    expect((await call.post('/api/auth/setup', { key, ...SETUP })).status).toBe(200)
    expect(await run(auth, ['setup', 'key'])).toMatchObject({ code: 1, out: '', err: expect.stringContaining('admin reset-link') })
  })

  it('admin create before the setup finishes it, so no key is printed afterwards', async () => {
    const db = await database()
    const answers: unknown[] = []
    const setup = {
      options: z.object({ publicRead: z.boolean().default(false) }),
      save: async (_c: unknown, a: unknown) => void answers.push(a),
    }
    const { auth, call, key } = await startAuth(db, { setup })
    expect(await run(auth, ['admin', 'create', 'Boss', '우리 팀'])).toMatchObject({ code: 0, out: expect.stringContaining('boss') })
    expect(answers).toMatchObject([{ options: { publicRead: false } }])
    expect((await db.pool.query('SELECT name FROM core.organization')).rows).toEqual([{ name: '우리 팀' }])
    expect((await call.post('/api/auth/setup', { key: key(), ...SETUP })).status).toBe(409)
    expect((await startAuth(db)).log).toEqual([])
    expect((await call.post('/api/auth/sign-in', { login: 'boss', password: PASSWORD })).status).toBe(200)
  })

  it('admin create explains what is wrong and never shows the password', async () => {
    const { auth } = await completedAuth(await database())
    expect(await run(auth, ['admin', 'create', 'A B'])).toMatchObject({ code: 1, err: expect.stringContaining('사용자 이름은') })
    const short = await run(auth, ['admin', 'create', 'second'], 'hunter2')
    expect(short).toMatchObject({ code: 1, err: expect.stringContaining('12자 이상') })
    expect(short.out + short.err).not.toContain('hunter2')
    expect(await run(auth, ['admin', 'create', 'owner.one'])).toMatchObject({ code: 1, err: expect.stringContaining('이미') })
  })

  it('admin list, grant and reset-link work on existing accounts', async () => {
    const db = await database()
    const { auth, call } = await completedAuth(db)
    expect((await run(auth, ['admin', 'create', 'second'])).code).toBe(0)
    await db.pool.query(`UPDATE core."user" SET role = 'user' WHERE username = 'second'`)
    expect((await run(auth, ['admin', 'list'])).out).toBe('owner.one  admin\nsecond     user')
    expect((await run(auth, ['admin', 'grant', 'Second'])).code).toBe(0)
    expect((await run(auth, ['admin', 'list'])).out).toContain('second     admin')
    expect(await run(auth, ['admin', 'grant', 'nobody'])).toMatchObject({ code: 1, err: expect.stringContaining('nobody') })

    const printed = await run(auth, ['admin', 'reset-link', 'second'])
    const key = /\/recover#([0-9A-Z-]{23})$/m.exec(printed.out)![1]!
    expect((await call.post('/api/auth/recover', { key, password: 'a brand new passphrase' })).status).toBe(204)
    expect(await run(auth, ['admin', 'reset-link'])).toMatchObject({ code: 1, err: expect.stringContaining('사용자 이름을 입력하세요') })
  })

  it('reset-link keeps the second factor unless it is told to drop it, and says which', async () => {
    const { auth, call } = await secondFactorAuth(await database())
    const keyOf = (out: string) => /\/recover#([0-9A-Z-]{23})$/m.exec(out)![1]!
    const plain = (await run(auth, ['admin', 'reset-link', 'owner.one'])).out
    expect(plain).toContain('2단계 인증은 그대로입니다')
    expect(plain).toContain('--reset-2fa')
    const signIn = () => call.post('/api/auth/sign-in', { login: 'owner.one', password: 'a brand new passphrase' })
    await call.post('/api/auth/recover', { key: keyOf(plain), password: 'a brand new passphrase' })
    expect((await signIn()).body.status).toBe('second_factor_required')

    const reset = (await run(auth, ['admin', 'reset-link', '--reset-2fa', 'owner.one'])).out
    expect(reset).toContain('인증 앱, 복구 코드, 패스키가 모두 지워집니다')
    await call.post('/api/auth/recover', { key: keyOf(reset), password: 'a brand new passphrase' })
    expect((await signIn()).body.status).toBe('signed_in')
  })

  it('reset-link does not talk about a second factor to an account without one', async () => {
    const { auth } = await completedAuth(await database())
    expect((await run(auth, ['admin', 'reset-link'])).out).not.toContain('2단계')
  })

  it('sign-in-policy names the accounts that must act now', async () => {
    const { auth, call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    await run(auth, ['admin', 'create', 'second'])
    const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    const response = new SoftwarePasskey(PUBLIC_URL).register(options)
    await call.post('/api/auth/passkeys', { state, response, name: 'MacBook' }, { cookie })
    expect((await run(auth, ['admin', 'sign-in-policy'])).out).toBe('로그인 방식: 비밀번호 (password)')

    const on = (await run(auth, ['admin', 'sign-in-policy', 'password-and-second-factor'])).out
    expect(on).toContain('실행 중인 서버에는 10초 안에')
    expect(on).toMatch(/등록하지 않은 계정: second\n.*먼저 등록할 수 있습니다.*바로 로그인해/)
    expect(on).toMatch(/복구 코드가 없는 계정: owner\.one\n/)
    // 다시 쳐도 남은 일을 보인다.
    for (const args of [[], ['password-and-second-factor']]) {
      const again = (await run(auth, ['admin', 'sign-in-policy', ...args])).out
      expect(again).toContain('비밀번호와 2단계 인증 (password-and-second-factor)')
      expect(again).toContain('등록하지 않은 계정: second')
      expect(again).not.toContain('바꿨습니다')
    }
    const off = (await run(auth, ['admin', 'sign-in-policy', 'password'])).out
    expect(off).toMatch(/2단계 인증을 켠 계정은 그대로.*: owner\.one/)
    expect(off).not.toContain('second,')
  })

  it('sign-in-policy says why it cannot require what the service does not offer', async () => {
    const { auth } = await completedAuth(await database())
    expect(await run(auth, ['admin', 'sign-in-policy', 'password-and-second-factor'])).toMatchObject({
      code: 1,
      out: '',
      err: expect.stringContaining('화면이 없'),
    })
  })

  it('reset-link needs no name on a single-account server, which refuses a second account', async () => {
    const { auth, call, key } = await startAuth(await database(), { singleAccount: true })
    await call.post('/api/auth/setup', { key: key(), password: PASSWORD })
    expect((await run(auth, ['admin', 'reset-link'])).out).toContain('/recover#')
    expect(await run(auth, ['admin', 'create', 'second'])).toMatchObject({ code: 1, err: expect.stringContaining('하나') })
  })
})

describe('askNewPassword', () => {
  const terminal = () => Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined })

  it('asks twice on a terminal and never echoes', async () => {
    const shown = new PassThrough()
    const text = () => String(shown.read() ?? '')
    const ask = async (...lines: string[]) => {
      const input = terminal()
      const answer = askNewPassword(input as unknown as NodeJS.ReadStream, shown)
      for (const line of lines) setImmediate(() => input.write(`${line}\r`))
      return answer
    }
    expect(await ask(PASSWORD, PASSWORD)).toBe(PASSWORD)
    const first = text()
    expect(first).toContain('비밀번호')
    expect(first).not.toContain('correct')
    await expect(ask(PASSWORD, 'different')).rejects.toThrow('다릅니다')
  })

  it('reads the first line when it is not a terminal', async () => {
    const input = new PassThrough()
    input.end(`${PASSWORD}\nsecond line\n`)
    expect(await askNewPassword(input as unknown as NodeJS.ReadStream, new PassThrough())).toBe(PASSWORD)
  })
})
