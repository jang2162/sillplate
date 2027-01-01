import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import Fastify from 'fastify'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { clientAddress, trustsProxy } from '../src/index.ts'
import { clientIp } from '../src/hono.ts'

const requests: { name: string; trust?: string; remoteAddress: string; forwarded?: string; expected: string }[] = [
  { name: 'no proxy trusted', remoteAddress: '10.0.0.1', forwarded: '1.2.3.4', expected: '10.0.0.1' },
  { name: 'one trusted proxy', trust: '10.0.0.1', remoteAddress: '10.0.0.1', forwarded: '1.2.3.4', expected: '1.2.3.4' },
  { name: 'untrusted sender', trust: '10.0.0.1', remoteAddress: '9.9.9.9', forwarded: '1.2.3.4', expected: '9.9.9.9' },
  { name: 'two trusted proxies', trust: '10.0.0.0/8', remoteAddress: '10.0.0.1', forwarded: '1.2.3.4, 10.0.0.2', expected: '1.2.3.4' },
  { name: 'forged leftmost', trust: '10.0.0.0/8', remoteAddress: '10.0.0.1', forwarded: '6.6.6.6, 1.2.3.4, 10.0.0.2', expected: '1.2.3.4' },
  { name: 'every hop trusted', trust: '10.0.0.0/8', remoteAddress: '10.0.0.1', forwarded: '10.0.0.3,10.0.0.2', expected: '10.0.0.3' },
  { name: 'mapped socket', trust: '10.0.0.0/8', remoteAddress: '::ffff:10.0.0.1', forwarded: '1.2.3.4', expected: '1.2.3.4' },
  {
    name: 'named range and IPv6',
    trust: 'loopback, fc00::/7',
    remoteAddress: '::1',
    forwarded: '2001:db8::1, fd00::2',
    expected: '2001:db8::1',
  },
  { name: 'empty header', trust: '10.0.0.1', remoteAddress: '10.0.0.1', forwarded: ' ', expected: '10.0.0.1' },
]

describe('clientAddress', () => {
  it.each(requests)('agrees with Fastify: $name', async ({ trust, remoteAddress, forwarded, expected }) => {
    const headers = forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }
    expect(clientAddress(trust)({ remoteAddress, headers })).toBe(expected)

    const app = Fastify(trust ? { trustProxy: trust } : {})
    app.get('/', async (req) => req.ip)
    expect((await app.inject({ url: '/', headers, remoteAddress })).body).toBe(expected)
    await app.close()
  })

  it.each(['not-an-ip', '1.2.3.4:5678', '<script>, 10.0.0.2'])('falls back to the socket when the header holds %s', (forwarded) => {
    const addressOf = clientAddress('10.0.0.0/8')
    expect(addressOf({ remoteAddress: '10.0.0.1', headers: { 'x-forwarded-for': forwarded } })).toBe('10.0.0.1')
  })

  it('joins repeated headers and returns undefined without a socket', () => {
    const addressOf = clientAddress('10.0.0.0/8')
    expect(addressOf({ remoteAddress: '10.0.0.1', headers: { 'x-forwarded-for': ['6.6.6.6', '1.2.3.4'] } })).toBe('1.2.3.4')
    expect(addressOf({ remoteAddress: undefined, headers: { 'x-forwarded-for': '1.2.3.4' } })).toBeUndefined()
  })
})

describe('clientIp', () => {
  const app = new Hono()
  const addressOf = clientAddress('loopback')
  app.get('/', (c) => c.json({ ip: clientIp(c, addressOf) ?? null }))

  it('reads the @hono/node-server socket', async () => {
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    try {
      await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())))
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      expect(await (await fetch(url, { headers: { 'x-forwarded-for': '1.2.3.4' } })).json()).toEqual({ ip: '1.2.3.4' })
      expect(await (await fetch(url)).json()).toEqual({ ip: '127.0.0.1' })
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('is undefined without a socket', async () => {
    expect(await (await app.request('/', { headers: { 'x-forwarded-for': '1.2.3.4' } })).json()).toEqual({ ip: null })
  })
})

describe('trustsProxy', () => {
  it('tells whether the peer itself is a trusted proxy', () => {
    const trusts = trustsProxy('10.0.0.0/8, loopback')
    expect([trusts('10.1.2.3'), trusts('127.0.0.1'), trusts('::ffff:10.1.2.3')]).toEqual([true, true, true])
    expect([trusts('192.168.0.1'), trusts('203.0.113.9'), trusts(undefined), trusts('not-an-ip')]).toEqual([false, false, false, false])
  })

  it('trusts nobody without TRUST_PROXY', () => {
    expect([trustsProxy(undefined)('127.0.0.1'), trustsProxy('')('127.0.0.1')]).toEqual([false, false])
  })
})
