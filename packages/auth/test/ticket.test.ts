import { describe, expect, it } from 'vitest'
import { tickets } from '../src/ticket.ts'

const SECRET = 'test-secret-test-secret-test-secret'

describe('tickets', () => {
  it('returns what was signed until it expires', () => {
    let now = 1_000
    const t = tickets(SECRET, () => now)
    const ticket = t.sign('step', { userId: 'u1' }, 500)
    expect(t.read('step', ticket)).toEqual({ userId: 'u1' })
    now = 1_500
    expect(t.read('step', ticket)).toBeNull()
  })

  it('is good for one purpose and one server only', () => {
    const ticket = tickets(SECRET).sign('step', { userId: 'u1' }, 60_000)
    expect(tickets(SECRET).read('passkey-sign-in', ticket)).toBeNull()
    expect(tickets(`${SECRET}x`).read('step', ticket)).toBeNull()
  })

  it('refuses anything that was changed', () => {
    const t = tickets(SECRET)
    const [body = '', signature = ''] = t.sign('step', { userId: 'u1' }, 60_000).split('.')
    const forged = Buffer.from(JSON.stringify({ userId: 'u2', expires: Date.now() + 60_000 })).toString('base64url')
    for (const bad of [
      undefined,
      '',
      body,
      `${body}.`,
      `.${signature}`,
      `${forged}.${signature}`,
      `${body}.${signature}.x`,
      `${body}.${signature}A`,
    ]) {
      expect(t.read('step', bad)).toBeNull()
    }
  })
})
