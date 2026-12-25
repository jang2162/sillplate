import { BlockList, isIP, isIPv4 } from 'node:net'

/** Fastify(`@fastify/proxy-addr`)와 Express가 함께 아는 대역 이름. */
const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal'])

/** `255.255.0.0` 꼴을 접두어 길이로. 1이 이어지지 않으면 null. */
function netmaskToPrefix(mask: string): number | null {
  const bits = mask
    .split('.')
    .map((n) => Number(n).toString(2).padStart(8, '0'))
    .join('')
  return /^1*0*$/.test(bits) ? bits.replace(/0+$/, '').length : null
}

/** IPv6 대역이 IPv4 전체(`::ffff:0:0/96`)를 품는가. `0.0.0.0/0`을 다르게 적은 것이다. */
function coversAllIPv4(address: string, prefix: number): boolean {
  const range = new BlockList()
  range.addSubnet(address, prefix, 'ipv6')
  return range.check('::ffff:0.0.0.0', 'ipv6') && range.check('::ffff:255.255.255.255', 'ipv6')
}

function problemOf(item: string): string | null {
  if (item === '') return '빈 항목이 있습니다'
  if (NAMED_RANGES.has(item)) return null
  const slash = item.lastIndexOf('/')
  const address = slash === -1 ? item : item.slice(0, slash)
  const family = isIP(address)
  if (family === 0) return `${item}: IP나 대역이 아닙니다(true와 홉 수는 받지 않습니다)`
  if (slash === -1) return null
  const range = item.slice(slash + 1)
  const prefix = /^\d+$/.test(range) ? Number(range) : family === 4 && isIPv4(range) ? netmaskToPrefix(range) : null
  if (prefix === null || prefix > (family === 4 ? 32 : 128)) return `${item}: 대역의 길이가 올바르지 않습니다`
  if (prefix === 0 || (family === 6 && coversAllIPv4(address, prefix))) {
    return `${item}: 모든 주소를 믿으면 누구나 클라이언트 IP를 속일 수 있습니다. 프록시의 주소나 대역만 적으세요`
  }
  return null
}

const split = (value: string) => value.split(',').map((item) => item.trim())

/** 쉼표 목록의 잘못된 항목마다 한 문장. 모두 맞으면 빈 배열. */
export function trustProxyProblems(value: string): string[] {
  return split(value).flatMap((item) => problemOf(item) ?? [])
}

/** 항목 앞뒤의 공백을 뗀 쉼표 목록. */
export function normalizeTrustProxy(value: string): string {
  return split(value).join(',')
}
