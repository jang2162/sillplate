import { expect, test } from 'vitest'
import { z } from 'zod'
import {
  ConfigError,
  checkConfig,
  coreBase,
  encryptionConfig,
  env,
  loadConfig,
  mergeFragments,
  redactValues,
  suggestKey,
} from '../src/index.ts'

const svc = z.object({ REFAPP_GREETING: env(z.string().default('hi'), { description: 'g' }) })
const base = {
  PUBLIC_URL: 'https://a.example.com',
  SECRET_ENCRYPTION_KEYS: 'k1:' + Buffer.alloc(32).toString('base64'),
}

test('collects all issues at once', () => {
  const r = checkConfig({ core: [coreBase, encryptionConfig], env: {} })
  if (r.ok) throw new Error('expected failure')
  expect(r.issues.map((i) => i.key).sort()).toEqual(['PUBLIC_URL', 'SECRET_ENCRYPTION_KEYS'])
  expect(r.issues.find((i) => i.key === 'PUBLIC_URL')!.message).toBe('필수입니다. 예) PUBLIC_URL=https://app.example.com')
})

test('ConfigError message lists every issue', () => {
  expect(() => loadConfig({ core: [coreBase], env: {} })).toThrow(/^설정 오류 1건:\n  - PUBLIC_URL: 필수입니다/)
  try {
    loadConfig({ core: [coreBase], env: {} })
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError)
    expect((e as ConfigError).issues).toHaveLength(1)
  }
})

test('file variant trims trailing newline', () => {
  const v = loadConfig({
    core: [coreBase, encryptionConfig],
    env: { PUBLIC_URL: base.PUBLIC_URL, SECRET_ENCRYPTION_KEYS_FILE: '/s' },
    readFile: () => base.SECRET_ENCRYPTION_KEYS + '\n',
  })
  expect(v.SECRET_ENCRYPTION_KEYS).toBe(base.SECRET_ENCRYPTION_KEYS)
})

test('file variant strips only one CRLF and reports unreadable files', () => {
  const v = loadConfig({
    core: [encryptionConfig],
    env: { SECRET_ENCRYPTION_KEYS_FILE: '/s' },
    readFile: () => base.SECRET_ENCRYPTION_KEYS + '\r\n',
  })
  expect(v.SECRET_ENCRYPTION_KEYS).toBe(base.SECRET_ENCRYPTION_KEYS)
  const r = checkConfig({
    core: [encryptionConfig],
    env: { SECRET_ENCRYPTION_KEYS_FILE: '/missing' },
    readFile: () => {
      throw new Error('ENOENT')
    },
  })
  if (r.ok) throw new Error('expected failure')
  expect(r.issues).toEqual([{ key: 'SECRET_ENCRYPTION_KEYS_FILE', code: 'file_unreadable', message: '파일을 읽을 수 없습니다(/missing).' }])
})

test('value and _FILE together is an error', () => {
  const r = checkConfig({
    core: [encryptionConfig],
    env: { SECRET_ENCRYPTION_KEYS: base.SECRET_ENCRYPTION_KEYS, SECRET_ENCRYPTION_KEYS_FILE: '/s' },
    readFile: () => base.SECRET_ENCRYPTION_KEYS,
  })
  if (r.ok) throw new Error('expected failure')
  expect(r.issues).toEqual([
    {
      key: 'SECRET_ENCRYPTION_KEYS',
      code: 'file_conflict',
      message: 'SECRET_ENCRYPTION_KEYS와 SECRET_ENCRYPTION_KEYS_FILE을 함께 줄 수 없습니다.',
    },
  ])
})

const aliased = z.object({
  REFAPP_GREETING: env(z.string().default('hi'), { description: 'g', aliases: ['OLD_GREETING'] }),
})

test('alias is used with a warning', () => {
  const r = checkConfig({ core: [], service: aliased, env: { OLD_GREETING: 'yo' } })
  if (!r.ok) throw new Error('expected success')
  expect(r.values.REFAPP_GREETING).toBe('yo')
  expect(r.warnings).toEqual(['OLD_GREETING은(는) REFAPP_GREETING(으)로 바뀌었습니다. 다음 메이저 버전에서 옛 이름은 받지 않습니다.'])
})

test('new name wins over alias with a warning', () => {
  const r = checkConfig({ core: [], service: aliased, env: { OLD_GREETING: 'yo', REFAPP_GREETING: 'new' } })
  if (!r.ok) throw new Error('expected success')
  expect(r.values.REFAPP_GREETING).toBe('new')
  expect(r.warnings).toEqual(['OLD_GREETING은(는) 무시됩니다. REFAPP_GREETING이(가) 우선합니다.'])
})

test('typo warning suggests the known key', () => {
  const r = checkConfig({ core: [coreBase], service: svc, env: { PUBLIC_URL: base.PUBLIC_URL, REFAPP_GREETNG: 'x' } })
  expect(r.warnings).toContain('REFAPP_GREETNG은(는) 알 수 없는 변수입니다. REFAPP_GREETING을(를) 뜻하셨나요?')
})

test('unrelated variables do not warn, onWarning receives warnings', () => {
  const seen: string[] = []
  loadConfig({
    core: [coreBase],
    service: svc,
    env: { PUBLIC_URL: base.PUBLIC_URL, TRUST_PROXY: '10.0.0.0/8', PATH: '/bin', REFAPP_ZZZZZZZZZZ: 'x' },
    onWarning: (m) => seen.push(m),
  })
  expect(seen).toEqual(['REFAPP_ZZZZZZZZZZ은(는) 알 수 없는 변수입니다.'])
})

test('secret values never appear in errors', () => {
  const r = checkConfig({ core: [encryptionConfig], env: { SECRET_ENCRYPTION_KEYS: 'not-valid-SUPERSECRET' } })
  expect(r.ok).toBe(false)
  expect(JSON.stringify(r)).not.toContain('SUPERSECRET')
})

test('duplicate keys across fragments throw', () =>
  expect(() => mergeFragments([coreBase, coreBase])).toThrow('설정 키 중복: DEPLOYMENT_MODE'))

test('redactValues masks secrets', () => {
  const v = loadConfig({ core: [coreBase, encryptionConfig], env: base })
  const red = redactValues(v, mergeFragments([coreBase, encryptionConfig]))
  expect(red.SECRET_ENCRYPTION_KEYS).toBe('****')
  expect(red.PORT).toBe(3000)
})

test('empty string counts as missing', () => {
  const r = checkConfig({ core: [coreBase], env: { PUBLIC_URL: '' } })
  if (r.ok) throw new Error('expected failure')
  expect(r.issues[0]).toEqual({ key: 'PUBLIC_URL', code: 'required', message: '필수입니다. 예) PUBLIC_URL=https://app.example.com' })
})

test('PUBLIC_URL accepts only http and https', () => {
  expect(checkConfig({ core: [coreBase], env: { PUBLIC_URL: 'http://localhost:3000' } }).ok).toBe(true)
  expect(checkConfig({ core: [coreBase], env: { PUBLIC_URL: 'ftp://x' } }).ok).toBe(false)
})

test('suggestKey picks the closest within distance 2', () => {
  expect(suggestKey('SMTP_PASWORD', ['SMTP_HOST', 'SMTP_PASSWORD'])).toBe('SMTP_PASSWORD')
  expect(suggestKey('ZZZ', ['SMTP_HOST'])).toBeUndefined()
})

test('typo warning never suggests a deprecated alias', () => {
  const r = checkConfig({ core: [], service: aliased, env: { OLD_GREETNG: 'x', REFAPP_GREETING: 'a' } })
  expect(r.warnings).toEqual([])
  const r2 = checkConfig({ core: [], service: aliased, env: { REFAPP_GREETNG: 'x' } })
  expect(r2.warnings).toEqual(['REFAPP_GREETNG은(는) 알 수 없는 변수입니다. REFAPP_GREETING을(를) 뜻하셨나요?'])
  const aliasOnly = z.object({ REFAPP_NAME: env(z.string().default('a'), { description: 'n', aliases: ['REFAPP_OLDNAME'] }) })
  const r3 = checkConfig({ core: [], service: aliasOnly, env: { REFAPP_OLDNAMX: 'x' } })
  expect(r3.warnings).toEqual(['REFAPP_OLDNAMX은(는) 알 수 없는 변수입니다.'])
})

test('secret _FILE that is empty after trimming counts as missing', () => {
  const r = checkConfig({ core: [encryptionConfig], env: { SECRET_ENCRYPTION_KEYS_FILE: '/s' }, readFile: () => '\n' })
  if (r.ok) throw new Error('expected failure')
  expect(r.issues).toEqual([
    { key: 'SECRET_ENCRYPTION_KEYS', code: 'required', message: '필수입니다. 예) SECRET_ENCRYPTION_KEYS=k1:<base64 32바이트>' },
  ])
})

test('a bad secret key length shows the keyring message but never the input', () => {
  const input = 'k1:' + Buffer.alloc(16, 7).toString('base64')
  const r = checkConfig({ core: [encryptionConfig], env: { SECRET_ENCRYPTION_KEYS: input } })
  expect(r.ok).toBe(false)
  if (r.ok) return
  expect(r.issues).toHaveLength(1)
  expect(r.issues[0]!.message).toContain('32바이트')
  expect(JSON.stringify(r)).not.toContain(input.slice(3))
})
