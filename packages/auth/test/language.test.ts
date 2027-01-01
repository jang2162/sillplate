import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adoptAccounts } from '../src/adopt.ts'
import { askNewPassword, authUsage, authUsageIn, parseAuthCommand, runAuthCommand } from '../src/cli.ts'
import type { Auth } from '../src/auth.ts'
import { textsOf } from '../src/texts.ts'
import { completedAuth, PASSWORD, rolesDatabase, SECOND_FACTOR, silentAuth, startAuth } from './helpers.ts'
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

const KOREAN = /\p{Script=Hangul}/u
const ENGLISH = { language: 'en', service: { name: 'guide', command: 'guide-server' } } as const
const SETUP = { organizationName: 'Team', signInPolicy: 'password', username: 'owner', password: PASSWORD }

async function run(auth: Auth, line: string, password = PASSWORD): Promise<string> {
  const lines: string[] = []
  const write = (l: string) => void lines.push(l)
  await runAuthCommand(auth, parseAuthCommand(line.split(' '))!, { out: write, err: write, askNewPassword: async () => password })
  return lines.join('\n')
}

describe('texts', () => {
  // 인자는 글 안에 끼워 넣기만 하므로 무엇을 줘도 된다.
  const render = (language: 'ko' | 'en') =>
    Object.entries(textsOf(language)).map(([name, text]) => {
      const value = typeof text === 'function' ? (text as (...args: unknown[]) => string)('x', 'y', 'z') : JSON.stringify(text)
      return [name, value] as const
    })

  it('has no Korean in English and no text that was left in English in Korean', () => {
    for (const [name, text] of render('en')) expect(text, name).not.toMatch(KOREAN)
    for (const [name, text] of render('ko')) expect(text, name).toMatch(KOREAN)
  })

  it('lists the same commands in both languages, and Korean stays the default', () => {
    const commands = (usage: readonly string[]) => usage.flatMap((l) => /^ {2}((?:setup|admin) [a-z-]+)/.exec(l)?.[1] ?? [])
    expect(commands(authUsageIn('en'))).toEqual(commands(authUsageIn('ko')))
    expect(commands(authUsageIn('en'))).toHaveLength(6)
    expect(authUsage).toEqual(authUsageIn('ko'))
    expect(silentAuth({} as TestDb).language).toBe('ko')
  })
})

describe('a server in English', () => {
  it('announces the setup, explains wrong input and prints its commands in English', async () => {
    const said: string[] = []
    const started = await startAuth(await database(), { ...ENGLISH, secondFactor: SECOND_FACTOR })
    expect(started.auth.language).toBe('en')
    expect(started.log.join('\n')).toContain('guide-server setup key')
    said.push(...started.log)

    const wrong = await started.call.post('/api/auth/setup', {
      key: started.key(),
      organizationName: '',
      signInPolicy: 'password',
      username: 'A B',
      password: 'short',
    })
    expect(wrong.status).toBe(400)
    expect(wrong.body.errors).toHaveLength(3)
    said.push(JSON.stringify(wrong.body))

    const printed = await run(started.auth, 'setup key')
    const key = /#([0-9A-Z-]{23})$/m.exec(printed)![1]!
    said.push(printed, await run(started.auth, 'admin sign-in-policy'), await run(started.auth, 'admin list'))
    expect((await started.call.post('/api/auth/setup', { key, ...SETUP })).status).toBe(200)

    for (const line of [
      'setup key',
      'admin create second',
      'admin create second',
      'admin create third',
      'admin list',
      'admin grant second',
      'admin grant nobody',
      'admin reset-link',
      'admin reset-link second',
      'admin sign-in-policy',
      'admin sign-in-policy password-and-second-factor',
      'admin sign-in-policy password',
    ]) {
      const printed = await run(started.auth, line, line.endsWith('third') ? 'password1234' : PASSWORD)
      expect(printed, line).not.toBe('')
      said.push(printed)
    }
    for (const text of said) expect(text).not.toMatch(KOREAN)
  })

  it('warns in English', async () => {
    const db = await database()
    const { call, warnings } = await completedAuth(db, ENGLISH)
    await call.get('/setup', { remoteAddress: '10.0.0.2', headers: { 'x-forwarded-for': '198.51.100.7' } })
    await adoptAccounts(db.owner.pool, {
      accounts: ['one', 'two'].map((username) => ({ id: randomUUID(), username, email: 'a@example.com', passwordHash: null })),
      language: 'en',
      onWarning: (m) => warnings.push(m),
    })
    expect(warnings.join('\n')).toContain('TRUST_PROXY')
    expect(warnings.join('\n')).toContain('two')
    for (const text of warnings) expect(text).not.toMatch(KOREAN)
  })

  it('asks for a password in English', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined })
    const shown = new PassThrough()
    const answer = askNewPassword(input as unknown as NodeJS.ReadStream, shown, 'en')
    for (const line of [PASSWORD, 'different']) setImmediate(() => input.write(`${line}\r`))
    await expect(answer).rejects.toThrow('different')
    expect(String(shown.read())).not.toMatch(KOREAN)
  })
})
