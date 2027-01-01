import { createHash } from 'node:crypto'
import { BlockList, isIP, isIPv4, isIPv6 } from 'node:net'

// 한도의 값은 docs/guides/setup-contract.md 「시도 제한」, 까닭은 ADR-0011 「틀린 비밀번호를 세는 법」이 정본이다.
const WINDOW_MS = 15 * 60 * 1000
const LOGIN = { perPair: 10, perAddress: 50 }
const KEY = { perAddress: 10, total: 100 }
const CODE = { perPair: 10, perAccount: 30 }
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_KEYS = 10_000

/** 열쇠마다 창 안의 시도 시각. 프로세스의 메모리에 있어 서버마다 따로 센다. */
class AttemptLog {
  readonly #entries = new Map<string, number[]>()
  readonly #limit: number
  readonly #maxKeys: number
  readonly #window: number

  constructor(limit: number, { maxKeys = MAX_KEYS, window = WINDOW_MS }: { maxKeys?: number; window?: number } = {}) {
    this.#limit = limit
    this.#maxKeys = maxKeys
    this.#window = window
  }

  #live(key: string, now: number): number[] {
    const stamps = (this.#entries.get(key) ?? []).filter((t) => t > now - this.#window)
    if (stamps.length === 0) this.#entries.delete(key)
    else this.#entries.set(key, stamps)
    return stamps
  }

  /** 막혀 있으면 풀리기까지 남은 ms, 아니면 0. */
  blockedFor(key: string, now: number): number {
    const stamps = this.#live(key, now)
    const oldest = stamps[stamps.length - this.#limit]
    return oldest === undefined ? 0 : oldest + this.#window - now
  }

  add(key: string, now: number): void {
    const stamps = this.#live(key, now)
    if (stamps.length === 0 && this.#entries.size >= this.#maxKeys) this.#evict(now)
    this.#entries.set(key, [...stamps, now])
  }

  removeOne(key: string, stamp: number): void {
    const stamps = this.#entries.get(key)
    const at = stamps?.indexOf(stamp) ?? -1
    if (!stamps || at < 0) return
    stamps.splice(at, 1)
    if (stamps.length === 0) this.#entries.delete(key)
  }

  /** 기록이 가장 적은 열쇠를 버린다. 넣은 순서로 버리면 새 열쇠를 쏟아부어 막힌 기록을 씻을 수 있다. */
  #evict(now: number): void {
    let pick: { key: string; count: number; last: number } | undefined
    for (const key of this.#entries.keys()) {
      const stamps = this.#live(key, now)
      if (stamps.length === 0) return
      const last = stamps.at(-1)!
      if (!pick || stamps.length < pick.count || (stamps.length === pick.count && last < pick.last))
        pick = { key, count: stamps.length, last }
    }
    if (pick) this.#entries.delete(pick.key)
  }
}

export type Admission =
  | { ok: false; retryAfterMs: number }
  /** `release`는 비밀번호가 맞았거나 견주지 못했을 때 부른다. 이 시도의 자리만 뺀다. 앞선 실패까지 지우면 자기 계정으로 로그인해 기록을 씻는다. */
  | { ok: true; release(): void }

export type LoginAttempt = {
  /** 사람이 친 그대로의 이름. 있는 계정인지는 보지 않는다. 없는 이름도 똑같이 막힌다. */
  login: string
  address: string | undefined
  /** 이 계정으로 전에 로그인한 브라우저의 표시(`browserMarks`). 있으면 이 브라우저의 횟수로만 센다. */
  browser?: string
}

export class LoginLimiter {
  readonly #pairs: AttemptLog
  readonly #addresses: AttemptLog
  readonly #now: () => number

  constructor(now: () => number = Date.now, opts: { maxKeys?: number } = {}) {
    this.#now = now
    this.#pairs = new AttemptLog(LOGIN.perPair, opts)
    this.#addresses = new AttemptLog(LOGIN.perAddress, opts)
  }

  /** 비밀번호를 견주기 **전에** 부른다. 받아 주면 자리를 먼저 잡는다. 나중에 세면 동시에 보낸 요청이 모두 통과한다. */
  begin({ login, address, browser }: LoginAttempt): Admission {
    const now = this.#now()
    const group = addressKey(address)
    // 이름은 길이 제한이 없어 해시로 줄인다.
    const pair = createHash('sha256')
      .update(browser === undefined ? `${group}\n${login}` : `browser\n${browser}`)
      .digest('base64url')
    const countsAddress = browser === undefined && !isPrivateAddress(address)
    const wait = this.#pairs.blockedFor(pair, now) || (countsAddress ? this.#addresses.blockedFor(group, now) : 0)
    if (wait > 0) return { ok: false, retryAfterMs: wait }

    this.#pairs.add(pair, now)
    if (countsAddress) this.#addresses.add(group, now)
    return {
      ok: true,
      release: () => {
        this.#pairs.removeOne(pair, now)
        if (countsAddress) this.#addresses.removeOne(group, now)
      },
    }
  }
}

/** 설정 키, 복구 키, 옛 관리자 토큰의 틀린 시도. 셋을 합쳐 센다. */
export class KeyLimiter {
  readonly #addresses = new AttemptLog(KEY.perAddress)
  readonly #total = new AttemptLog(KEY.total)
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** 사람이 정한 값(옛 관리자 토큰)을 견주기 **전에** 부른다. 까닭은 `LoginLimiter.begin`과 같다. */
  begin(address: string | undefined): Admission {
    const now = this.#now()
    const group = isPrivateAddress(address) ? undefined : addressKey(address)
    const wait = this.#total.blockedFor('', now) || (group === undefined ? 0 : this.#addresses.blockedFor(group, now))
    if (wait > 0) return { ok: false, retryAfterMs: wait }
    this.#total.add('', now)
    if (group !== undefined) this.#addresses.add(group, now)
    return {
      ok: true,
      release: () => {
        this.#total.removeOne('', now)
        if (group !== undefined) this.#addresses.removeOne(group, now)
      },
    }
  }

  /** 이미 틀린 것으로 밝혀진 키 하나를 적는다. 한도에 닿아 있으면 적지 않고 남은 ms를 돌려준다. */
  wrong(address: string | undefined): number {
    const attempt = this.begin(address)
    return attempt.ok ? 0 : attempt.retryAfterMs
  }
}

/**
 * 인증 앱의 6자리 코드. 비밀번호를 맞힌 사람만 여기에 온다.
 *
 * 6자리는 주소를 바꿔 가며 맞힐 수 있을 만큼 좁다. 그래서 처음 보는 브라우저는 모두 합쳐 계정마다 하루 30번까지만 받는다.
 * 비밀번호를 아는 남이 이것으로 주인을 막을 수 있지만, 전에 로그인한 브라우저는 따로 세고 복구 코드와 패스키는 막히지 않는다.
 * 비밀번호를 바꾸면 `account`가 달라져 처음부터 다시 센다.
 */
export class CodeLimiter {
  readonly #pairs = new AttemptLog(CODE.perPair)
  readonly #accounts = new AttemptLog(CODE.perAccount, { window: DAY_MS })
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** 코드를 견주기 **전에** 부른다. 까닭은 `LoginLimiter.begin`과 같다. */
  begin({ account, address, browser }: { account: string; address?: string; browser?: string }): Admission {
    const now = this.#now()
    const pair = browser === undefined ? `${account}\n${addressKey(address)}` : `${account}\nbrowser ${browser}`
    const stranger = browser === undefined
    const wait = this.#pairs.blockedFor(pair, now) || (stranger ? this.#accounts.blockedFor(account, now) : 0)
    if (wait > 0) return { ok: false, retryAfterMs: wait }
    this.#pairs.add(pair, now)
    if (stranger) this.#accounts.add(account, now)
    return {
      ok: true,
      release: () => {
        this.#pairs.removeOne(pair, now)
        if (stranger) this.#accounts.removeOne(account, now)
      },
    }
  }
}

const PRIVATE = new BlockList()
for (const [net, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const)
  PRIVATE.addSubnet(net, prefix, 'ipv4')
PRIVATE.addAddress('::1', 'ipv6')
PRIVATE.addSubnet('fc00::', 7, 'ipv6')
PRIVATE.addSubnet('fe80::', 10, 'ipv6')

/** 듀얼스택 소켓은 IPv4 연결을 `::ffff:1.2.3.4`로 준다. */
function unmapped(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  return v4 !== undefined && isIPv4(v4) ? v4 : ip
}

/** 프록시일 수 있는 주소인가. 모르는 주소도 그렇게 본다. 한 사람이라고 믿고 막을 근거가 없다. */
export function isPrivateAddress(raw: string | undefined): boolean {
  const ip = unmapped(raw ?? '')
  const family = isIP(ip)
  return family === 0 || PRIVATE.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

/** 세는 단위. IPv6는 한 회선이 /64를 통째로 받으므로 앞 64비트로 묶는다. */
function addressKey(raw: string | undefined): string {
  const ip = unmapped(raw ?? '')
  if (!isIPv6(ip)) return ip
  const [head = '', tail] = ip.split('%')[0]!.toLowerCase().split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length)
  const groups = [...left, ...Array<string>(zeros).fill('0'), ...right]
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(':')}::/64`
}
