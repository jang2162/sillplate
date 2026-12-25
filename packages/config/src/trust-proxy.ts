import { isIP, isIPv4 } from 'node:net'

/** `255.255.0.0` 꼴을 접두어 길이로. 1이 이어지지 않으면 null. */
function netmaskToPrefix(mask: string): number | null {
  const bits = mask
    .split('.')
    .map((n) => Number(n).toString(2).padStart(8, '0'))
    .join('')
  return /^1*0*$/.test(bits) ? bits.replace(/0+$/, '').length : null
}

type Interval = [start: bigint, end: bigint]

/** Fastify(`@fastify/proxy-addr`)와 Express가 함께 아는 대역 이름. */
const NAMED: Record<string, string[]> = {
  loopback: ['127.0.0.0/8', '::1/128'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
  uniquelocal: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
}

const V4_IN_V6 = 0xffffn << 32n
const ALL_V4: Interval = [V4_IN_V6, V4_IN_V6 | 0xffff_ffffn]

const v4ToInt = (address: string) => address.split('.').reduce((n, part) => (n << 8n) | BigInt(part), 0n)

function v6ToInt(address: string): bigint {
  // `isIP`를 통과한 주소만 온다. 영역 표시(`%eth0`)는 값이 아니고, 끝의 IPv4 표기는 16비트 둘로 바꾼다.
  const hex = address.replace(/%.*$/, '').replace(/[\d.]+$/, (tail) => {
    if (!tail.includes('.')) return tail
    const n = v4ToInt(tail)
    return `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`
  })
  const [head = '', rest] = hex.split('::')
  const parts = (s: string | undefined) => (s ? s.split(':') : [])
  const left = parts(head)
  const right = parts(rest)
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => '0')
  return [...left, ...zeros, ...right].reduce((n, part) => (n << 16n) | BigInt(`0x${part}`), 0n)
}

/** 항목을 IPv6 공간의 구간으로. IPv4는 IPv4-mapped 자리(`::ffff:0:0/96`)에 놓는다. 이미 검증한 항목만 받는다. */
function intervalsOf(item: string): Interval[] {
  if (Object.hasOwn(NAMED, item)) return NAMED[item]!.flatMap(intervalsOf)
  const [address = '', range] = item.split('/')
  const v4 = isIPv4(address)
  const bits = v4 ? 32 : 128
  const prefix = range === undefined ? bits : isIPv4(range) ? netmaskToPrefix(range)! : Number(range)
  const size = 1n << BigInt(bits - prefix)
  const start = ((v4 ? v4ToInt(address) : v6ToInt(address)) / size) * size + (v4 ? V4_IN_V6 : 0n)
  return [[start, start + size - 1n]]
}

/** 합치면 IPv4 전체를 믿게 되는가. IPv6 전체는 IPv4-mapped 자리를 품으므로 함께 걸린다. */
function coversEveryone(items: string[]): boolean {
  const sorted = items.flatMap(intervalsOf).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  let next = ALL_V4[0]
  for (const [start, end] of sorted) {
    if (start > next) return false
    if (end >= next) next = end + 1n
    if (next > ALL_V4[1]) return true
  }
  return false
}

const EVERYONE = '모든 주소를 믿으면 누구나 클라이언트 IP를 속일 수 있습니다. 프록시의 주소나 대역만 적으세요'

function problemOf(item: string): string | null {
  if (item === '') return '빈 항목이 있습니다'
  if (Object.hasOwn(NAMED, item)) return null
  const slash = item.lastIndexOf('/')
  const address = slash === -1 ? item : item.slice(0, slash)
  const family = isIP(address)
  if (family === 0) return `${item}: IP나 대역이 아닙니다(true와 홉 수는 받지 않습니다)`
  if (slash === -1) return null
  const range = item.slice(slash + 1)
  const prefix = /^\d+$/.test(range) ? Number(range) : family === 4 && isIPv4(range) ? netmaskToPrefix(range) : null
  if (prefix === null || prefix > (family === 4 ? 32 : 128)) return `${item}: 대역의 길이가 올바르지 않습니다`
  if (prefix === 0 || coversEveryone([item])) {
    return `${item}: ${EVERYONE}`
  }
  return null
}

const split = (value: string) => value.split(',').map((item) => item.trim())

/** 쉼표 목록의 잘못된 항목마다 한 문장. 모두 맞으면 빈 배열. */
export function trustProxyProblems(value: string): string[] {
  const items = split(value)
  const problems = items.flatMap((item) => problemOf(item) ?? [])
  if (problems.length === 0 && coversEveryone(items)) problems.push(`목록을 합치면 모든 주소입니다. ${EVERYONE}`)
  return problems
}

/** 항목 앞뒤의 공백을 뗀 쉼표 목록. */
export function normalizeTrustProxy(value: string): string {
  return split(value).join(',')
}
