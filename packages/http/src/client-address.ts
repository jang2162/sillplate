import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import proxyAddr from '@fastify/proxy-addr'

export type AddressSource = {
  /** 소켓의 상대 주소(`socket.remoteAddress`). */
  remoteAddress: string | undefined
  headers: Record<string, string | string[] | undefined>
}

/** 요청의 클라이언트 IP. 소켓 주소를 모르면 `undefined`이고, 그때 어떻게 할지는 부르는 쪽이 정한다. */
export type AddressOf = (source: AddressSource) => string | undefined

const compile = (trustProxy: string) => proxyAddr.compile(trustProxy.split(',').map((item) => item.trim()))

/** 바로 앞의 상대가 `TRUST_PROXY`에 든 프록시인가. `X-Forwarded-Proto`처럼 프록시가 붙인 머리말을 믿을지 가를 때 쓴다. */
export function trustsProxy(trustProxy: string | undefined): (remoteAddress: string | undefined) => boolean {
  if (!trustProxy) return () => false
  const trust = compile(trustProxy)
  return (remoteAddress) => remoteAddress !== undefined && isIP(remoteAddress) !== 0 && trust(remoteAddress, 0)
}

/**
 * `TRUST_PROXY`(검증한 쉼표 목록)로 클라이언트 IP를 구하는 함수를 만든다. 값이 없으면 `X-Forwarded-For`를 읽지 않는다.
 * Fastify의 `request.ip`와 같은 라이브러리로 판정한다. 다만 헤더에서 고른 값이 IP가 아니면 소켓 주소를 돌려준다.
 * 아무 글자나 요청 한도의 열쇠가 되면 한도를 피할 수 있다.
 */
export function clientAddress(trustProxy: string | undefined): AddressOf {
  if (!trustProxy) return ({ remoteAddress }) => remoteAddress
  const trust = compile(trustProxy)
  return ({ remoteAddress, headers }) => {
    if (remoteAddress === undefined) return undefined
    const forwarded = headers['x-forwarded-for']
    // proxy-addr이 요청에서 읽는 것은 이 둘뿐이다.
    const request = {
      socket: { remoteAddress },
      headers: { 'x-forwarded-for': Array.isArray(forwarded) ? forwarded.join(',') : forwarded },
    } as unknown as IncomingMessage
    const address = proxyAddr(request, trust)
    return isIP(address) ? address : remoteAddress
  }
}
