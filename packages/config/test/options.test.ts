import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { checkConfig, composeEnvironment, coreBase, encryptionConfig, env } from '../src/index.ts'
import type { ConfigIssue } from '../src/index.ts'

const service = z.object({
  NOTES_DATA_DIR: env(z.string(), { description: 'd' }),
  NOTES_TOKEN: env(z.string().min(32).regex(/^\w+$/).optional(), { description: 't', secret: true, rule: '32자 이상이어야 합니다.' }),
})
const PUBLIC_URL = 'https://a.example.com'
const LONG = 'x'.repeat(32)

const issuesOf = (r: { ok: boolean; issues?: ConfigIssue[] }) => (r.issues ?? []).map(({ key, code }) => [key, code])

describe('renamed', () => {
  const check = (source: Record<string, string>, extra: { readFile?: (p: string) => string; skip?: string[] } = {}) =>
    checkConfig({
      core: [coreBase],
      service,
      env: { PUBLIC_URL, ...source },
      renamed: { DATA_DIR: 'NOTES_DATA_DIR', NOTES_SECRET: 'NOTES_TOKEN' },
      ...extra,
    })

  it('rejects an old name and does not also ask for the new one', () => {
    const r = check({ DATA_DIR: '/private/path' })
    expect(issuesOf(r)).toEqual([['DATA_DIR', 'renamed']])
    expect(JSON.stringify(r)).toContain('NOTES_DATA_DIR')
    expect(JSON.stringify(r)).not.toContain('/private/path')
  })

  it('warns when the new name has the same value, and rejects a different one', () => {
    const same = check({ DATA_DIR: '/d', NOTES_DATA_DIR: '/d' })
    expect(same.ok).toBe(true)
    expect(same.warnings).toEqual([expect.stringContaining('DATA_DIR')])
    expect(issuesOf(check({ DATA_DIR: '/d', NOTES_DATA_DIR: '/e' }))).toEqual([['DATA_DIR', 'renamed']])
  })

  it('ignores an empty old name', () => {
    expect(check({ DATA_DIR: '', NOTES_DATA_DIR: '/d' })).toMatchObject({ ok: true, warnings: [] })
  })

  it('still reports a bad value under the new name', () => {
    expect(issuesOf(check({ NOTES_DATA_DIR: '/d', NOTES_SECRET: LONG, NOTES_TOKEN: 'short' }))).toEqual([
      ['NOTES_SECRET', 'renamed'],
      ['NOTES_TOKEN', 'invalid'],
    ])
  })

  it('covers the _FILE variant of a secret', () => {
    const readFile = () => `${LONG}\n`
    expect(issuesOf(check({ NOTES_DATA_DIR: '/d', NOTES_SECRET_FILE: '/run/a' }, { readFile }))).toEqual([['NOTES_SECRET_FILE', 'renamed']])
    expect(check({ NOTES_DATA_DIR: '/d', NOTES_SECRET_FILE: '/run/a', NOTES_TOKEN_FILE: '/run/a' }, { readFile }).ok).toBe(true)
    expect(check({ NOTES_DATA_DIR: '/d', NOTES_SECRET: LONG, NOTES_TOKEN_FILE: '/run/a' }, { readFile }).ok).toBe(true)
  })

  it('never shows an old secret', () => {
    expect(JSON.stringify(check({ NOTES_DATA_DIR: '/d', NOTES_SECRET: 'SUPERSECRET' }))).not.toContain('SUPERSECRET')
  })

  it('throws on a mistake in the table', () => {
    expect(() => checkConfig({ core: [], service, env: {}, renamed: { OLD: 'NOTES_TYPO' } })).toThrow('NOTES_TYPO')
    expect(() => checkConfig({ core: [], service, env: {}, renamed: { NOTES_TOKEN: 'NOTES_DATA_DIR' } })).toThrow('NOTES_TOKEN')
  })
})

describe('issue codes and rule', () => {
  it('shows the rule once instead of the value', () => {
    const r = checkConfig({ core: [], service, env: { NOTES_DATA_DIR: '/d', NOTES_TOKEN: 'SUPER SECRET' } })
    expect(r).toMatchObject({ ok: false, issues: [{ key: 'NOTES_TOKEN', code: 'invalid', message: '32자 이상이어야 합니다.' }] })
    expect(r.ok ? [] : r.issues).toHaveLength(1)
    expect(JSON.stringify(r)).not.toContain('SUPER')
  })

  it('marks required and invalid values', () => {
    expect(issuesOf(checkConfig({ core: [coreBase, encryptionConfig], env: { PORT: 'x', SECRET_ENCRYPTION_KEYS: 'bad' } }))).toEqual([
      ['PUBLIC_URL', 'required'],
      ['PORT', 'invalid'],
      ['SECRET_ENCRYPTION_KEYS', 'invalid'],
    ])
  })
})

describe('unknown variable warnings', () => {
  const own = z.object({
    NODE_ENV: env(z.string().default('production'), { description: 'n' }),
    NOTES_NAME: env(z.string().default('n'), { description: 'n' }),
  })

  it('leaves out NODE_* and ignored names but keeps real typos', () => {
    const r = checkConfig({
      core: [],
      service: own,
      env: { NODE_VERSION: '24.1.0', NOTES_HOST_PORT: '80', NOTES_NAMR: 'x' },
      ignore: ['NOTES_HOST_PORT'],
    })
    expect(r.warnings).toEqual(['NOTES_NAMR은(는) 알 수 없는 변수입니다. NOTES_NAME을(를) 뜻하셨나요?'])
  })
})

describe('selfhostOnly', () => {
  it('rejects cloud only', () => {
    const check = (DEPLOYMENT_MODE: string) => checkConfig({ core: [coreBase], env: { PUBLIC_URL, DEPLOYMENT_MODE }, selfhostOnly: true })
    expect(issuesOf(check('cloud'))).toEqual([['DEPLOYMENT_MODE', 'cloud_unsupported']])
    expect(check('selfhost').ok).toBe(true)
    expect(checkConfig({ core: [], env: { DEPLOYMENT_MODE: 'cloud' }, selfhostOnly: true }).ok).toBe(false)
    expect(checkConfig({ core: [coreBase], env: { PUBLIC_URL, DEPLOYMENT_MODE: 'cloud' } }).ok).toBe(true)
  })
})

describe('composeEnvironment', () => {
  const text = JSON.stringify({
    services: {
      db: {},
      app: { environment: { PUBLIC_URL, NOTES_DATA_DIR: '/a$$b', NOTES_TOKEN_FILE: '/run/secrets/t', PORT: '3000', GONE: null } },
    },
  })

  it('reads one service, restores $ and lists what it cannot read', () => {
    expect(composeEnvironment(text, 'app')).toEqual({
      env: { PUBLIC_URL, NOTES_DATA_DIR: '/a$b', NOTES_TOKEN_FILE: '/run/secrets/t', PORT: '3000' },
      unread: ['NOTES_TOKEN'],
    })
    expect(composeEnvironment(text, 'db')).toEqual({ env: {}, unread: [] })
  })

  it('feeds checkConfig, which skips what it cannot read', () => {
    const { env: source, unread } = composeEnvironment(text, 'app')
    const required = z.object({ ...service.shape, NOTES_TOKEN: env(z.string().min(32), { description: 't', secret: true }) })
    const r = checkConfig({ core: [coreBase], service: required, env: source, skip: unread })
    expect(r).toMatchObject({ ok: true, warnings: ['NOTES_TOKEN은(는) 여기서 읽을 수 없어 검증하지 않았습니다.'] })
    expect(issuesOf(checkConfig({ core: [coreBase], service: required, env: source }))).toEqual([['NOTES_TOKEN_FILE', 'file_unreadable']])
  })

  it('does not echo the input in errors', () => {
    expect(() => composeEnvironment('SUPERSECRET', 'app')).toThrow(/^(?!.*SUPERSECRET)/)
    expect(() => composeEnvironment(text, 'web')).toThrow('web (있는 서비스: db, app)')
  })
})
