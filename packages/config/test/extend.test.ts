import Fastify from 'fastify'
import { describe, expect, it, test } from 'vitest'
import { z } from 'zod'
import {
  checkConfig,
  coreBase,
  DEFAULT_ORG_ID,
  DEFAULT_ORG_SLUG,
  encryptionConfig,
  extendFragment,
  getEnvMeta,
  publicConfig,
  renderConfigDocs,
  renderEnvExample,
} from '../src/index.ts'

test('default organization values never change', () => {
  expect(DEFAULT_ORG_ID).toBe('00000000-0000-7000-8000-000000000001')
  expect(DEFAULT_ORG_SLUG).toBe('default')
  expect(z.uuidv7().safeParse(DEFAULT_ORG_ID).success).toBe(true)
})

describe('extendFragment', () => {
  const base = extendFragment(coreBase, {
    PUBLIC_URL: { aliases: ['NOTES_PUBLIC_URL'], selfhostDefault: 'http://localhost:3000/' },
    HOST: { selfhostDefault: '127.0.0.1' },
    PORT: { aliases: ['NOTES_PORT'], selfhostDefault: '8787' },
  })
  const check = (env: Record<string, string>) => checkConfig({ core: [base], env })

  it('accepts the old name with a warning', () => {
    const r = check({ NOTES_PUBLIC_URL: 'https://n.example.com/', TRUST_PROXY: '10.0.0.0/8' })
    expect(r).toMatchObject({ ok: true, values: { PUBLIC_URL: 'https://n.example.com' } })
    expect(r.warnings).toEqual([expect.stringContaining('NOTES_PUBLIC_URL')])
  })

  it('fills selfhost defaults through the core validation', () => {
    const r = check({})
    expect(r).toMatchObject({ ok: true, values: { PUBLIC_URL: 'http://localhost:3000', HOST: '127.0.0.1', PORT: 8787 } })
    expect(r.ok && publicConfig(r.values, base).publicUrl).toBe('http://localhost:3000')
  })

  it('keeps the core rules in cloud mode', () => {
    expect(check({ DEPLOYMENT_MODE: 'cloud' })).toMatchObject({ ok: false, issues: [{ key: 'PUBLIC_URL' }] })
    expect(check({ DEPLOYMENT_MODE: 'cloud', PUBLIC_URL: 'https://a.example.com' })).toMatchObject({
      ok: true,
      values: { HOST: '0.0.0.0', PORT: 3000 },
    })
  })

  it('does not change the original fragment', () => {
    expect(getEnvMeta(coreBase.shape.PUBLIC_URL!)?.aliases).toBeUndefined()
    expect(checkConfig({ core: [coreBase], env: {} }).ok).toBe(false)
    expect(getEnvMeta(base.shape.PUBLIC_URL!)).toMatchObject({ public: 'publicUrl' })
    expect(getEnvMeta(base.shape.LOG_LEVEL!)).toBeDefined()
  })

  it('documents both modes', () => {
    expect(renderEnvExample(base)).toContain('# (cloud: 필수)\nPUBLIC_URL=http://localhost:3000/\n')
    expect(renderConfigDocs(base, 't')).toContain('| `HOST` | 아니오 | `127.0.0.1` (cloud: 0.0.0.0) |')
  })

  it('rejects mistakes when the schema is built', () => {
    expect(() => extendFragment(coreBase, { PUBLIC_ULR: {} })).toThrow('PUBLIC_ULR')
    expect(() => extendFragment(coreBase, { PORT: { selfhostDefault: 'x' } })).toThrow('PORT')
    expect(() => extendFragment(encryptionConfig, { SECRET_ENCRYPTION_KEYS: { selfhostDefault: 'x' } })).toThrow('시크릿')
  })
})

describe('TRUST_PROXY', () => {
  const read = (value: string) => checkConfig({ core: [coreBase], env: { PUBLIC_URL: 'https://a.example.com', TRUST_PROXY: value } })

  it.each([
    ['127.0.0.1', '127.0.0.1'],
    ['10.0.0.0/8, 172.16.0.0/12', '10.0.0.0/8,172.16.0.0/12'],
    ['10.0.0.0/255.0.0.0', '10.0.0.0/255.0.0.0'],
    ['loopback,uniquelocal, linklocal', 'loopback,uniquelocal,linklocal'],
    ['::1', '::1'],
    ['fc00::/7', 'fc00::/7'],
    ['fe80::1%eth0', 'fe80::1%eth0'],
    ['0.0.0.0/1,128.0.0.0/2', '0.0.0.0/1,128.0.0.0/2'],
    ['128.0.0.0/1,1.0.0.0/8', '128.0.0.0/1,1.0.0.0/8'],
    ['::ffff:10.0.0.0/104', '::ffff:10.0.0.0/104'],
  ])('accepts %s, and Fastify does too', (value, expected) => {
    expect(read(value)).toMatchObject({ ok: true, values: { TRUST_PROXY: expected } })
    expect(() => Fastify({ trustProxy: expected })).not.toThrow()
  })

  it.each([
    'true',
    '1',
    'proxy.internal',
    '0.0.0.0/0',
    '::/0',
    '10.0.0.0/0.0.0.0',
    '::ffff:0:0/96',
    '0:0:0:0:0:ffff:0:0/96',
    '10.0.0.0/33',
    '10.0.0.0/255.0.255.0',
    '10.0.0.0/x',
    '127.0.0.1,',
    '0.0.0.0/1,128.0.0.0/1',
    '0.0.0.0/1,128.0.0.0/2, 192.0.0.0/2',
    '::/1,8000::/1',
    '::ffff:0:0/97,128.0.0.0/1',
    '::ffff:0.0.0.0/97,::ffff:128.0.0.0/97',
  ])('rejects %s', (value) => {
    expect(read(value)).toMatchObject({ ok: false, issues: [{ key: 'TRUST_PROXY' }] })
  })

  it('reports every bad item', () => {
    const r = read('true,10.0.0.1,0.0.0.0/0')
    expect(r.ok ? '' : r.issues[0]?.message).toMatch(/true.*0\.0\.0\.0\/0/)
  })

  it('treats an empty value as unset', () => {
    expect(read('').ok).toBe(true)
  })
})
