/** CLI와 앱이 쓰는 쪽. 진짜 HTTP로 서버를 부르고, 브라우저가 나르는 숫자를 진짜 포트로 받는다. */
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { mountCore } from '@sillplate/http/hono'
import { startPostgres } from '@sillplate/testing'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Auth, AuthOptions } from '../src/auth.ts'
import { ConnectError, startConnect } from '../src/connect-program.ts'
import { openBrowser, openWayBack } from '../src/connect-node.ts'
import { mountAuth } from '../src/hono.ts'
import { completedAuth, PUBLIC_URL, rolesDatabase } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let cleanup: (() => Promise<unknown>)[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const close of cleanup.reverse()) await close()
  cleanup = []
})
afterAll(async () => {
  await server?.stop()
})

async function listen(auth: Auth): Promise<string> {
  const app = new Hono()
  mountCore(app, { publicConfig: async () => ({ publicUrl: PUBLIC_URL, ...(await auth.publicConfig()) }), readiness: [] })
  mountAuth(app, auth)
  const node = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  cleanup.push(() => new Promise((resolve) => node.close(resolve)))
  await new Promise((resolve) => node.once('listening', resolve))
  return `http://127.0.0.1:${(node.address() as AddressInfo).port}`
}

const http = { PUBLIC_URL: 'http://127.0.0.1' }
async function ready(config: Partial<AuthOptions['config']> = http) {
  const db = await rolesDatabase(server.url)
  cleanup.push(() => db.close())
  const connect: AuthOptions['connect'] = { issue: async (_client, { user, name }) => ({ token: `token of ${user.username} on ${name}` }) }
  const started = await completedAuth(db, { connect }, config)
  /** 로그인한 브라우저가 승인한다. */
  const approve = async (url: string) => {
    const request = new URL(url).hash.slice(1)
    const { body } = await started.call.post('/api/auth/connect/review', { request }, { cookie: started.cookie })
    const reply = await started.call.post('/api/auth/connect/approve', { request, userId: body.user.id }, { cookie: started.cookie })
    return reply.body as { code: string; tag: string; returnTo: string | null }
  }
  return { ...started, approve, address: await listen(started.auth) }
}

/** 브라우저가 폼을 보내는 것. */
const submit = (to: string, fields: Record<string, string>, init: RequestInit = {}) =>
  fetch(to, { method: 'POST', body: new URLSearchParams(fields), ...init })
/** 정해진 답만 하는 서버. */
async function dummy(status: number, body: string, type = 'application/json'): Promise<string> {
  const node = createServer((_, response) => response.writeHead(status, { 'content-type': type }).end(body))
  cleanup.push(() => new Promise((resolve) => node.close(resolve)))
  await new Promise<void>((resolve) => node.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(node.address() as AddressInfo).port}`
}
const kindOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ConnectError ? e.kind : e),
  )

describe('startConnect', () => {
  it('connects with the number a person typed', async () => {
    const { address, approve } = await ready()
    const connect = await startConnect<{ token: string }>({ server: `${address}/`, name: 'build-server' })
    expect(connect).toMatchObject({ code: null, expiresIn: 600 })
    expect(await kindOf(connect.finish('000000'))).toBe('connect_code_invalid')
    const { code, returnTo } = await approve(connect.url)
    expect(returnTo).toBeNull()
    expect(await connect.finish(`${code.slice(0, 3)} ${code.slice(3)}`)).toMatchObject({
      user: { username: 'owner.one' },
      result: { token: 'token of owner.one on build-server' },
    })
    expect(await kindOf(connect.finish(code))).toBe('connect_expired')
  })

  it.each<[string, number, string, string?]>([
    ['without the address', 404, '{}'],
    ['that asks for a login first', 401, '{"error":"unauthorized"}'],
    ['that answers every address with its page', 200, '<!doctype html>', 'text/html'],
    ['that only knows GET', 405, ''],
  ])('tells an older server %s from a failure', async (_name, status, body, type) => {
    expect(await kindOf(startConnect({ server: await dummy(status, body, type), name: 'x' }))).toBe('unsupported')
  })

  it('keeps what the server said, and tells no answer from a bad one', async () => {
    const problem = JSON.stringify({ status: 403, code: 'permission_denied', reason: 'not_a_member', userMessage: '멤버가 아닙니다.' })
    const refused = await startConnect({ server: await dummy(403, problem), name: 'x' }).catch((e: ConnectError) => e)
    expect(refused).toMatchObject({ kind: 'refused', status: 403, reason: 'not_a_member', userMessage: '멤버가 아닙니다.' })
    expect(await kindOf(startConnect({ server: await dummy(502, 'Bad gateway', 'text/plain'), name: 'x' }))).toBe('unavailable')
    expect(await kindOf(startConnect({ server: 'http://127.0.0.1:1', name: 'x' }))).toBe('offline')
  })

  it('does not go on over http when the server is published on https', async () => {
    const { address } = await ready({ PUBLIC_URL })
    expect(await kindOf(startConnect({ server: address, name: 'x' }))).toBe('plain_http')
  })

  it('does not hand anything but a web address to the browser', async () => {
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'not an address', undefined]) {
      const reply = JSON.stringify({ request: 'r', tag: 't', expiresIn: 600, url })
      expect(await kindOf(startConnect({ server: await dummy(200, reply), name: 'x' }))).toBe('unsupported')
    }
  })
})

describe('openWayBack', () => {
  it('takes the number from the browser and answers it after the program is done', async () => {
    const { address, approve } = await ready()
    const back = await openWayBack()
    cleanup.push(() => back.close())
    expect(back.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const connect = await startConnect<{ token: string }>({ server: address, name: 'mac', returnTo: back.address })
    expect(connect.code).toMatch(/^.{4}-.{4}$/)
    const order: string[] = []
    const received = back.receive(connect.tag, async (came) => {
      const done = await connect.finish('code' in came ? came.code : '')
      order.push('finished')
      return { page: '로그인했습니다. <이 탭>은 닫아도 됩니다.', value: done.result.token }
    })
    const { code, tag, returnTo } = await approve(connect.url)
    expect(returnTo).toBe(back.address)
    const page = await submit(returnTo!, { tag, code })
    order.push('answered')
    expect(await received).toBe('token of owner.one on mac')
    expect(order).toEqual(['finished', 'answered'])
    expect(page.status).toBe(200)
    expect(Object.fromEntries(page.headers)).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
    })
    const html = await page.text()
    expect(html).toContain('&#60;이 탭&#62;')
    expect(html).not.toContain(code)
    expect(page.url).toBe(`${back.address}/`) // 숫자가 주소에 없다.
  })

  it('is told when the browser denied', async () => {
    const back = await openWayBack()
    cleanup.push(() => back.close())
    const received = back.receive('T'.repeat(22), async (came) => ({ page: '거부했습니다.', value: came }))
    await submit(back.address, { tag: 'T'.repeat(22), denied: '1' })
    expect(await received).toEqual({ denied: true })
  })

  it('takes nothing that is not its own, and still takes the real one afterwards', async () => {
    const back = await openWayBack()
    cleanup.push(() => back.close())
    const tag = 'T'.repeat(22)
    const seen: unknown[] = []
    const received = back.receive(tag, async (came) => (seen.push(came), { page: 'ok', value: came }))
    const port = Number(new URL(back.address).port)
    const code = '123456'
    expect((await submit(back.address, { tag: 'X'.repeat(22), code: '999999' })).status).toBe(404)
    expect((await submit(back.address, { code: '999999' })).status).toBe(404)
    expect((await submit(back.address, { tag })).status).toBe(404)
    expect((await submit(back.address, { tag, code: 'abc' })).status).toBe(404)
    expect((await submit(`${back.address}/other`, { tag, code })).status).toBe(404)
    expect((await fetch(`${back.address}/?tag=${tag}&code=${code}`)).status).toBe(404)
    expect((await submit(back.address, { tag, code }, { headers: { 'content-type': 'application/json' } })).status).toBe(404)
    expect((await submit(back.address, { tag, code, x: 'x'.repeat(5000) }).catch(() => ({ status: 404 }))).status).toBe(404)
    // 다른 이름을 이 컴퓨터로 푸는 사이트(DNS 재지정).
    const rebound = await new Promise<number>((resolve) => {
      const sent = httpRequest(
        {
          port,
          host: '127.0.0.1',
          method: 'POST',
          headers: { host: `evil.example:${port}`, 'content-type': 'application/x-www-form-urlencoded' },
        },
        (r) => resolve(r.statusCode!),
      )
      sent.end(`tag=${tag}&code=${code}`)
    })
    expect(rebound).toBe(404)
    expect(seen).toEqual([])
    expect((await submit(back.address, { tag, code })).status).toBe(200)
    expect(await received).toEqual({ code })
    expect((await submit(back.address, { tag, code })).status).toBe(404) // 한 번만 받는다.
    expect(seen).toHaveLength(1)
  })

  it('tells the browser when the program failed, and fails the program', async () => {
    const back = await openWayBack()
    cleanup.push(() => back.close())
    const received = back.receive('T'.repeat(22), () => Promise.reject(new Error('disk full')), { failed: '터미널을 확인하세요.' })
    received.catch(() => undefined)
    const page = await submit(back.address, { tag: 'T'.repeat(22), code: '123456' })
    expect(page.status).toBe(500)
    const html = await page.text()
    expect(html).toContain('<p>터미널을 확인하세요.</p>')
    expect(html).not.toContain('disk full')
    await expect(received).rejects.toThrow('disk full')
  })

  it('stops waiting when it is closed or aborted, and the port is free again', async () => {
    const closed = await openWayBack()
    const waiting = closed.receive('T'.repeat(22), async () => ({ page: '', value: 1 }))
    waiting.catch(() => undefined)
    await closed.close()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    await expect(fetch(closed.address)).rejects.toThrow()

    const back = await openWayBack()
    cleanup.push(() => back.close())
    const signal = AbortSignal.timeout(30)
    await expect(back.receive('T'.repeat(22), async () => ({ page: '', value: 1 }), { signal })).rejects.toMatchObject({
      name: 'TimeoutError',
    })
  })
})

describe('openBrowser', () => {
  it('says whether something opened the address, so that the program can ask for the number instead', async () => {
    const url = 'https://notes.example.com/connect#abc'
    const ran: string[][] = []
    const run = (ok: boolean) => async (file: string, args: string[]) => (ran.push([file, ...args]), ok)
    expect(await openBrowser(url, { platform: 'darwin', run: run(true) })).toBe(true)
    expect(await openBrowser(url, { platform: 'linux', run: run(false) })).toBe(false)
    expect(await openBrowser(url, { platform: 'win32', run: run(true) })).toBe(true)
    expect(ran).toEqual([
      ['open', url],
      ['xdg-open', url],
      ['rundll32', 'url.dll,FileProtocolHandler', url],
    ])
    for (const bad of ['file:///etc/passwd', '-a Calculator', 'javascript:1']) {
      expect(await openBrowser(bad, { platform: 'darwin', run: run(true) })).toBe(false)
    }
    expect(ran).toHaveLength(3)
  })

  it('answers false when the program is not installed', async () => {
    expect(await openBrowser('https://notes.example.com/', { platform: 'linux', env: { PATH: '/nonexistent' } })).toBe(false)
  })
})
