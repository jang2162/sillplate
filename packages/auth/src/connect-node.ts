import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * 같은 컴퓨터의 브라우저에서 CLI가 숫자를 받는 쪽(ADR-0015). Node의 기본 모듈만 쓴다.
 * 브라우저가 다른 컴퓨터에 있으면(SSH) 쓰지 않는다. 그 브라우저의 `127.0.0.1`은 이 컴퓨터가 아니다.
 */

/** 브라우저가 가져온 것. */
export type CameBack = { code: string } | { denied: true }

export type WayBack = {
  /** `startConnect`의 `returnTo`. */
  address: string
  /**
   * 브라우저가 올 때까지 기다린다. `tag`가 이 요청의 것이 아니면 못 본 것으로 한다. 다른 사이트도 이 포트에 보낼 수 있다.
   * `handle`이 끝난 뒤에 그 `page`를 브라우저에 보인다. 던지면 브라우저에는 `failed`(기본은 영어)를 보이고 그대로 던진다.
   */
  receive<T>(
    tag: string,
    handle: (came: CameBack) => Promise<{ page: string; value: T }>,
    opts?: { signal?: AbortSignal; failed?: string },
  ): Promise<T>
  close(): Promise<void>
}

const MAX_BODY = 1024
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
}

const escape = (page: string) => page.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const html = (page: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><p>${escape(page)}</p>`

/** 폼의 본문. 폼이 아니거나 너무 길면 null. */
async function formOf(request: IncomingMessage): Promise<URLSearchParams | null> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded') return null
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk
    if (body.length > MAX_BODY) return null
  }
  return new URLSearchParams(body)
}

/** `127.0.0.1`의 빈 포트에서 듣는다. 밖에서는 닿지 않는다. 끝나면 `close`를 부른다. */
export async function openWayBack(): Promise<WayBack> {
  type Waiting = { tag: string; take(came: CameBack, response: ServerResponse): void }
  let waiting: Waiting | null = null
  const stop = new AbortController()
  let host = ''

  const server = createServer((request, response) => {
    const refuse = () => void response.writeHead(404, { ...HEADERS, connection: 'close' }).end()
    const receive = async () => {
      if (request.method !== 'POST' || request.url !== '/' || request.headers.host !== host) return refuse()
      const form = await formOf(request)
      const code = form?.get('code') ?? ''
      const came: CameBack | null = form?.get('denied') === '1' ? { denied: true } : /^[0-9]{6}$/.test(code) ? { code } : null
      if (!came || !waiting || form?.get('tag') !== waiting.tag) return refuse()
      const { take } = waiting
      waiting = null
      take(came, response)
    }
    receive().catch(refuse)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    address: `http://${host}`,

    receive(tag, handle, { signal, failed = 'Something went wrong. Check your terminal.' } = {}) {
      const ends = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
      return new Promise((resolve, reject) => {
        const end = () => {
          waiting = null
          reject(ends.reason)
        }
        if (ends.aborted) return end()
        ends.addEventListener('abort', end, { once: true })
        waiting = {
          tag,
          take(came, response) {
            ends.removeEventListener('abort', end)
            handle(came).then(
              ({ page, value }) => response.writeHead(200, HEADERS).end(html(page), () => resolve(value)),
              (e: unknown) => response.writeHead(500, HEADERS).end(html(failed), () => reject(e)),
            )
          },
        }
      })
    },

    async close() {
      stop.abort()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

type Run = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<boolean>

/** 여는 프로그램이 없거나 실패로 끝나면 false. */
const run: Run = (file, args, env) =>
  new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: 'ignore', detached: true })
    child.once('error', () => resolve(false))
    child.once('exit', (code) => resolve(code === 0))
    // 브라우저가 뜬 채로 끝나지 않는 것이 있다. 여기까지 왔으면 열린 것이다.
    setTimeout(() => resolve(true), 3000).unref()
    child.unref()
  })

const OPENERS: Partial<Record<NodeJS.Platform, [string, ...string[]]>> = {
  darwin: ['open'],
  win32: ['rundll32', 'url.dll,FileProtocolHandler'],
}

/**
 * 기본 브라우저로 연다. 열지 못했으면 false다. 그때는 `returnTo` 없이 다시 시작해 사람이 숫자를 옮겨 적게 한다(컨테이너, 화면 없는 서버).
 * 셸을 거치지 않는다.
 */
export async function openBrowser(
  url: string,
  opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; /** 시험에서 바꿔 끼운다. */ run?: Run } = {},
): Promise<boolean> {
  if (!/^https?:\/\//.test(url)) return false
  const [file, ...args] = OPENERS[opts.platform ?? process.platform] ?? ['xdg-open']
  return (opts.run ?? run)(file, [...args, url], opts.env)
}
