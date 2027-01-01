import { createHmac } from 'node:crypto'

/**
 * 떠 있는 서버를 밖에서 두드려 docs/guides/setup-contract.md 「첫 설정 계약」을 지키는지 본다.
 * HTTP와 로그와 명령만 쓰므로 서버의 언어를 가리지 않는다.
 */
export type SetupContractTarget = {
  /** 요청을 보낼 주소. 첫 설정을 하지 않은 **빈 서버**여야 한다. 관리자를 만들고 시도 제한을 다 쓴다. */
  baseUrl: string
  /** 서버가 아는 공개 주소(`PUBLIC_URL`). `baseUrl`과 달라도 된다. 프록시 없이 https 서버를 확인할 수 있다. */
  publicUrl: string
  /** 서버가 지금까지 표준 출력에 쓴 글 전체. */
  readLog(): string | Promise<string>
  /** `<서비스> <args>`를 실행하고 표준 출력을 돌려준다. 종료 코드가 0이 아니면 던진다. */
  run(args: string[]): Promise<string>
  /** 첫 설정 전에는 401이고, 로그인하면 401이 아니어야 하는 GET 주소. 하나 이상. */
  protectedPaths: string[]
  /** 계정이 하나뿐인 서버. 사용자 이름을 보내지 않고, 관리자 이름을 쓰는 명령을 부르지 않는다. */
  singleAccount?: boolean
}

type Json = Record<string, any>
type Reply = { status: number; headers: Headers; json: Json; text: string; cookies: string[] }

const KEY = /[0-9A-HJKMNP-TV-Z]{5}(?:-[0-9A-HJKMNP-TV-Z]{5}){3}/
const WRONG_KEY = '00000-00000-00000-00000'
// 완성형과 조합형이 다른 글자를 넣어 둔다.
const PASSWORDS = ['첫설정계약 비밀번호 one', '첫설정계약 비밀번호 two', '첫설정계약 비밀번호 three'] as const

/**
 * 어긋난 첫 자리에서 던진다. 모두 지키면 확인한 것의 이름을 돌려준다.
 * 부르는 쪽은 이 목록이 비지 않았는지 함께 본다.
 */
export async function checkSetupContract(target: SetupContractTarget): Promise<string[]> {
  const { baseUrl, publicUrl, protectedPaths, singleAccount = false } = target
  if (protectedPaths.length === 0) throw new Error('protectedPaths에 첫 설정 전에 닫혀 있어야 할 주소를 하나 이상 적으세요.')
  const origin = new URL(publicUrl).origin
  const https = publicUrl.startsWith('https:')
  const done: string[] = []

  const step = async (name: string, check: () => Promise<void>) => {
    try {
      await check()
    } catch (e) {
      throw new Error(`첫 설정 계약에 어긋납니다: ${name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
    }
    done.push(name)
  }
  const expect = (ok: boolean, what: string) => {
    if (!ok) throw new Error(what)
  }

  const send = async (
    method: string,
    path: string,
    opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
  ): Promise<Reply> => {
    const headers: Record<string, string> = { origin, ...opts.headers }
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
    if (opts.cookie) headers.cookie = opts.cookie
    const res = await fetch(new URL(path, baseUrl), {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      redirect: 'manual',
    })
    const text = await res.text()
    let json: Json = {}
    try {
      json = JSON.parse(text) as Json
    } catch {
      // 본문이 없거나 화면이다.
    }
    return { status: res.status, headers: res.headers, json, text, cookies: res.headers.getSetCookie() }
  }
  const post = (path: string, body?: unknown, cookie?: string, headers?: Record<string, string>) =>
    send('POST', path, { body, cookie, headers })

  const expectProblem = (reply: Reply, status: number, code: string, reason?: string) => {
    const got = `${reply.status} ${reply.json.code} ${reply.json.reason}`
    expect(
      reply.status === status && reply.json.code === code && (reason === undefined || reply.json.reason === reason),
      `${status} ${code} ${reason ?? ''}를 기대했는데 ${got}입니다`,
    )
    expect(reply.headers.get('content-type')?.startsWith('application/problem+json') === true, '오류가 application/problem+json이 아닙니다')
  }
  const expectStatus = (reply: Reply, status: number) =>
    expect(reply.status === status, `${status}를 기대했는데 ${reply.status}입니다: ${reply.text.slice(0, 200)}`)

  const keyIn = (text: string, page: 'setup' | 'recover') => {
    const link = text.split('\n').findLast((line) => line.trim().startsWith(`${publicUrl}/${page}#`))
    const key = link && KEY.exec(link.slice(link.indexOf('#')))?.[0]
    if (!key) throw new Error(`${publicUrl}/${page}#<키> 링크가 없습니다`)
    expect(
      text.split('\n').some((line) => line.includes(key) && !line.includes('#')),
      '링크와 따로 적은 키가 없습니다',
    )
    return key
  }

  const login = singleAccount ? {} : { login: 'contract-owner' }
  const setupBody = (key: string, password: string) => ({
    key,
    signInPolicy: 'password',
    password,
    ...(singleAccount ? {} : { organizationName: '계약 확인', username: 'Contract-Owner' }),
  })
  const signIn = (password: string, cookie?: string) => post('/api/auth/sign-in', { ...login, password }, cookie)
  const session = (cookie?: string, headers?: Record<string, string>) => send('GET', '/api/auth/session', { cookie, headers })

  let firstKey = ''
  let key = ''
  let cookie = ''
  /** 복구를 마친 브라우저의 쿠키. */
  let browser = ''

  await step('공개 설정이 첫 설정이 필요하다고 알린다', async () => {
    const { json } = await send('GET', '/api/config')
    expect(json.publicUrl === publicUrl, `publicUrl이 ${publicUrl}이 아닙니다: ${json.publicUrl}`)
    expect(json.auth?.setup?.required === true, 'auth.setup.required가 true가 아닙니다')
    expect(json.auth.setup.signInPolicies?.includes('password') === true, 'signInPolicies에 password가 없습니다')
    expect(json.auth.singleAccount === singleAccount, 'singleAccount가 다릅니다')
  })

  await step('로그에 링크와 키가 있다', async () => {
    firstKey = keyIn(await target.readLog(), 'setup')
  })

  await step('첫 설정 전에는 API가 401이다', async () => {
    for (const path of protectedPaths) {
      for (const method of ['GET', 'POST']) expectProblem(await send(method, path), 401, 'unauthenticated')
    }
  })

  await step('틀린 키와 깨진 본문을 거절한다', async () => {
    expectProblem(await post('/api/auth/setup/check', { key: WRONG_KEY }), 401, 'unauthenticated', 'setup_key_invalid')
    expectProblem(await post('/api/auth/setup/check', {}), 400, 'validation_failed')
    const wrong = await post('/api/auth/setup', { ...setupBody(WRONG_KEY, 'short') })
    expectProblem(wrong, 401, 'unauthenticated', 'setup_key_invalid')
    expect(wrong.json.errors === undefined, '키가 틀렸는데 다른 필드의 오류를 알립니다')
  })

  await step('다른 화면과 http로 온 비밀값을 거절한다', async () => {
    const body = { key: firstKey }
    expectProblem(
      await post('/api/auth/setup/check', body, undefined, { origin: 'https://contract.invalid' }),
      403,
      'permission_denied',
      'cross_origin',
    )
    expectProblem(
      await post('/api/auth/setup/check', body, undefined, { 'sec-fetch-site': 'cross-site' }),
      403,
      'permission_denied',
      'cross_origin',
    )
    if (https)
      expectProblem(
        await post('/api/auth/setup/check', body, undefined, { origin: origin.replace('https:', 'http:') }),
        403,
        'permission_denied',
        'https_required',
      )
  })

  await step('새 키를 내면 앞의 키가 무효가 된다', async () => {
    key = keyIn(await target.run(['setup', 'key']), 'setup')
    expect(key !== firstKey, '같은 키를 다시 냈습니다')
    expectProblem(await post('/api/auth/setup/check', { key: firstKey }), 401, 'unauthenticated', 'setup_key_invalid')
    for (const form of [
      key,
      key.toLowerCase().replaceAll('-', ''),
      ` ${key.replaceAll('-', ' ')} `,
      key.replaceAll('0', 'O').replaceAll('1', 'l'),
    ]) {
      const checked = await post('/api/auth/setup/check', { key: form })
      expectStatus(checked, 200)
      const left = Date.parse(checked.json.expiresAt) - Date.now()
      expect(left > 23 * 3_600_000 && left < 25 * 3_600_000, `키의 기간이 24시간이 아닙니다: ${checked.json.expiresAt}`)
    }
  })

  await step('맞는 키에만 필드의 오류를 알린다', async () => {
    const reply = await post('/api/auth/setup', setupBody(key, 'short'))
    expectProblem(reply, 400, 'validation_failed')
    expect(reply.json.errors?.some((e: Json) => e.path === 'password') === true, 'errors에 password가 없습니다')
  })

  await step('동시에 마치려 해도 한 명만 된다', async () => {
    const replies = await Promise.all([1, 2].map(() => post('/api/auth/setup', setupBody(key, PASSWORDS[0].normalize('NFC')))))
    const winner = replies.find((r) => r.status === 200)
    const loser = replies.find((r) => r !== winner)
    expect(winner !== undefined && loser !== undefined, `한 명만 되어야 합니다: ${replies.map((r) => r.status).join()}`)
    expectProblem(loser!, 409, 'conflict', 'setup_completed')
    expect(winner!.json.status === 'signed_in' && winner!.json.user?.role === 'admin', '마친 사람이 관리자로 로그인되지 않았습니다')
    expect(winner!.headers.get('cache-control')?.includes('no-store') === true, 'Cache-Control: no-store가 없습니다')
    expect(!winner!.text.includes(key) && !winner!.text.includes(PASSWORDS[0]), '응답에 키나 비밀번호가 있습니다')
    cookie = jar(winner!.cookies)
  })

  await step('세션은 안전한 쿠키로만 받는다', async () => {
    const set = (await signIn(PASSWORDS[0])).cookies
    for (const line of set) {
      const attributes = line.toLowerCase().split(/;\s*/)
      expect(
        attributes.includes('httponly') && attributes.includes('samesite=lax'),
        `HttpOnly, SameSite=Lax가 없습니다: ${line.split('=')[0]}`,
      )
      expect(!https || attributes.includes('secure'), `Secure가 없습니다: ${line.split('=')[0]}`)
    }
    expectStatus(await session(cookie), 200)
    expectProblem(await session(), 401, 'unauthenticated')
    for (const part of cookie.split('; ')) {
      const value = decodeURIComponent(part.slice(part.indexOf('=') + 1))
      for (const candidate of new Set([value, value.split('.')[0]!])) {
        expectProblem(await session(undefined, { authorization: `Bearer ${candidate}` }), 401, 'unauthenticated')
      }
    }
    expectProblem(await session(cookie.split('; ').map(tamper).join('; ')), 401, 'unauthenticated')
    for (const path of protectedPaths) expect((await send('GET', path, { cookie })).status !== 401, `로그인했는데 ${path}가 401입니다`)
  })

  await step('끝난 첫 설정은 다시 열리지 않는다', async () => {
    const { json } = await send('GET', '/api/config')
    expect(json.auth?.setup?.required === false, 'auth.setup.required가 false가 아닙니다')
    for (const path of ['/api/auth/setup', '/api/auth/setup/check'])
      expectProblem(await post(path, setupBody(key, PASSWORDS[1])), 409, 'conflict', 'setup_completed')
    await target.run(['setup', 'key']).then(
      () => expect(false, 'setup key가 새 키를 냈습니다'),
      () => undefined,
    )
  })

  await step('틀린 비밀번호와 없는 계정을 구별하지 않는다', async () => {
    expectStatus(await signIn(PASSWORDS[0].normalize('NFD')), 200)
    const wrong = await signIn(PASSWORDS[1])
    expectProblem(wrong, 401, 'unauthenticated', 'invalid_credentials')
    if (singleAccount) return
    const unknown = await post('/api/auth/sign-in', { login: 'contract-nobody', password: PASSWORDS[1] })
    expect(JSON.stringify({ ...unknown.json, requestId: '' }) === JSON.stringify({ ...wrong.json, requestId: '' }), '답이 서로 다릅니다')
  })

  await step('비밀번호를 바꾸면 다른 세션이 끊긴다', async () => {
    const other = jar((await signIn(PASSWORDS[0])).cookies)
    const body = { currentPassword: PASSWORDS[0], newPassword: PASSWORDS[1] }
    expectProblem(
      await post('/api/auth/change-password', body, cookie, { origin: 'https://contract.invalid' }),
      403,
      'permission_denied',
      'cross_origin',
    )
    expectStatus(await post('/api/auth/change-password', body, cookie), 204)
    expectStatus(await session(cookie), 200)
    expectStatus(await session(other), 401)
    expectStatus(await signIn(PASSWORDS[0]), 401)
  })

  await step('남이 틀려도 전에 로그인한 브라우저는 막히지 않는다', async () => {
    let blocked: Reply | undefined
    for (let i = 0; i < 12 && !blocked; i++) {
      const reply = await signIn(PASSWORDS[2])
      if (reply.status !== 401) blocked = reply
    }
    if (!blocked) throw new Error('12번 틀려도 막지 않습니다')
    expectProblem(blocked, 429, 'rate_limited', 'too_many_attempts')
    expect(Number(blocked.headers.get('retry-after')) > 0, 'Retry-After가 없습니다')
    expectStatus(await signIn(PASSWORDS[1], cookie), 200)
  })

  await step('틀린 키가 쏟아져도 맞는 복구 키는 통한다', async () => {
    const replies = await Promise.all(Array.from({ length: 110 }, () => post('/api/auth/recover/check', { key: WRONG_KEY })))
    const limited = replies.find((r) => r.status === 429)
    if (!limited) throw new Error('틀린 키 110번을 막지 않습니다')
    expectProblem(limited, 429, 'rate_limited', 'too_many_attempts')
    expectProblem(
      replies.find((r) => r.status === 401)!,
      401,
      'unauthenticated',
      'recovery_key_invalid',
    )

    const recoveryKey = keyIn(await target.run(['admin', 'reset-link', ...(singleAccount ? [] : ['contract-owner'])]), 'recover')
    expectStatus(await post('/api/auth/recover/check', { key: recoveryKey }), 200)
    const recovered = await post('/api/auth/recover', { key: recoveryKey, password: PASSWORDS[2] })
    expectStatus(recovered, 204)
    expectStatus(await session(cookie), 401)
    expectStatus(await session(jar(recovered.cookies)), 401)
    expect((await post('/api/auth/recover', { key: recoveryKey, password: PASSWORDS[1] })).status !== 204, '복구 키를 두 번 쓸 수 있습니다')
    // 막혀 있던 이 브라우저도 복구를 마치면 들어온다.
    browser = jar(recovered.cookies)
    const back = await signIn(PASSWORDS[2], browser)
    expectStatus(back, 200)
    const out = await post('/api/auth/sign-out', undefined, jar(back.cookies))
    expectStatus(out, 204)
    expectStatus(await session(jar(back.cookies)), 401)
  })

  const secrets: string[] = []
  const { json: config } = await send('GET', '/api/config')
  // 2단계 인증은 내놓는 서버만 본다.
  if (config.auth?.secondFactors?.includes('totp')) {
    const secondStep = (body: Json, from: Reply) => post('/api/auth/sign-in/second-factor', body, jar([...from.cookies]))
    const expectSecondStep = async (reply: Reply) => {
      expect(reply.status === 200 && reply.json.status === 'second_factor_required', `둘째 단계를 묻지 않습니다: ${reply.text}`)
      expect(reply.json.user === undefined, '로그인하지 않은 답에 계정이 있습니다')
      expectProblem(await session(jar(reply.cookies)), 401, 'unauthenticated')
      for (const path of protectedPaths) {
        expectProblem(await send('GET', path, { cookie: jar(reply.cookies) }), 401, 'unauthenticated')
      }
    }
    let secret = ''
    let codes: string[] = []
    let known = ''

    await step('인증 앱은 코드로 확인해야 켜진다', async () => {
      // 복구를 마친 브라우저의 표시가 있어야 앞에서 다 쓴 한도에 막히지 않는다.
      const signedIn = await signIn(PASSWORDS[2], browser)
      known = jar([...signedIn.cookies])
      const setup = await post('/api/auth/totp/setup', undefined, known)
      expectStatus(setup, 200)
      secret = setup.json.secret
      expect(
        setup.json.uri?.startsWith('otpauth://totp/') && setup.json.uri.includes(secret),
        'uri가 secret을 담은 otpauth 주소가 아닙니다',
      )
      const { state } = setup.json
      const wrong = await post('/api/auth/totp', { state, code: otherCode(secret) }, known)
      expectProblem(wrong, 401, 'unauthenticated', 'second_factor_invalid')
      const on = await post('/api/auth/totp', { state, code: totp(secret, -1) }, known)
      expectStatus(on, 200)
      codes = on.json.recoveryCodes ?? []
      expect(codes.length >= 8 && new Set(codes).size === codes.length, '복구 코드가 여덟 개가 안 되거나 겹칩니다')
      secrets.push(secret, ...codes)
    })

    await step('2단계 인증을 켜면 비밀번호만으로 열리지 않는다', async () => {
      const reply = await signIn(PASSWORDS[2], known)
      await expectSecondStep(reply)
      expectProblem(await secondStep({ code: otherCode(secret) }, reply), 401, 'unauthenticated', 'second_factor_invalid')
      const done = await secondStep({ code: totp(secret, 0) }, reply)
      expect(done.status === 200 && done.json.status === 'signed_in', `맞는 코드로 로그인되지 않습니다: ${done.text}`)
      expectStatus(await session(jar(done.cookies)), 200)
    })

    await step('코드와 복구 코드는 한 번만 통한다', async () => {
      const reply = await signIn(PASSWORDS[2], known)
      expectProblem(await secondStep({ code: totp(secret, 0) }, reply), 401, 'unauthenticated', 'second_factor_invalid')
      expectStatus(await secondStep({ recoveryCode: codes[0] }, reply), 200)
      expectProblem(await secondStep({ recoveryCode: codes[0] }, reply), 401, 'unauthenticated', 'second_factor_invalid')
    })

    await step('틀린 비밀번호는 2단계 인증이 켜졌는지 알리지 않는다', async () => {
      expectProblem(await signIn(PASSWORDS[0], known), 401, 'unauthenticated', 'invalid_credentials')
    })

    await step('복구 링크는 --reset-2fa일 때만 2단계 인증을 지운다', async () => {
      const name = singleAccount ? [] : ['contract-owner']
      const recoverWith = async (...flags: string[]) => {
        const recoveryKey = keyIn(await target.run(['admin', 'reset-link', ...name, ...flags]), 'recover')
        const checked = await post('/api/auth/recover/check', { key: recoveryKey })
        expect(checked.json.resetsSecondFactor === flags.length > 0, 'resetsSecondFactor가 다릅니다')
        const recovered = await post('/api/auth/recover', { key: recoveryKey, password: PASSWORDS[2] })
        expectStatus(recovered, 204)
        expectStatus(await session(jar(recovered.cookies)), 401)
        return signIn(PASSWORDS[2], jar(recovered.cookies))
      }
      await expectSecondStep(await recoverWith())
      const reply = await recoverWith('--reset-2fa')
      expect(reply.json.status === 'signed_in', `2단계 인증이 지워지지 않았습니다: ${reply.text}`)
      known = jar(reply.cookies)
    })

    await step('로그인 방식을 바꾸면 도는 서버가 따른다', async () => {
      const policy = (...args: string[]) => target.run(['admin', 'sign-in-policy', ...args])
      const shown = await policy('password-and-second-factor')
      expect(singleAccount || shown.includes('contract-owner'), '아직 등록하지 않은 계정의 이름을 보이지 않습니다')
      const until = Date.now() + 10_000
      let status = 200
      while (status !== 401 && Date.now() < until) {
        status = (await session(known)).status
        if (status !== 401) await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(status === 401, '2단계 인증을 거치지 않은 세션이 10초 뒤에도 통합니다')
      const reply = await signIn(PASSWORDS[2], known)
      expect(reply.json.status === 'second_factor_setup_required', `등록을 요구하지 않습니다: ${reply.text}`)
      expectProblem(await session(jar(reply.cookies)), 401, 'unauthenticated')
      await policy('password')
      const back = await signIn(PASSWORDS[2], known)
      expect(back.json.status === 'signed_in', `비밀번호만으로 로그인되지 않습니다: ${back.text}`)
    })
  }

  await step('로그에는 안내의 키 말고 비밀값이 없다', async () => {
    const log = await target.readLog()
    expect(log.split(firstKey).length === 3, '설정 키가 안내의 두 줄 말고 다른 곳에도 있습니다')
    for (const secret of [key, ...secrets, ...PASSWORDS, ...PASSWORDS.map((p) => p.normalize('NFD'))])
      expect(!log.includes(secret), '로그에 키나 비밀번호가 있습니다')
  })

  return done
}

/** `Set-Cookie` 값들을 다음 요청의 `Cookie`로. 비운 쿠키는 뺀다. */
function jar(lines: string[]): string {
  return lines
    .filter((line) => !/;\s*max-age=0(;|$)/i.test(line))
    .map((line) => line.split(';', 1)[0]!)
    .join('; ')
}

/** 서명이나 난수의 한 글자를 바꾼다. */
function tamper(pair: string): string {
  const at = pair.indexOf('=') + 5
  return pair.slice(0, at) + (pair[at] === 'A' ? 'B' : 'A') + pair.slice(at + 1)
}

/** RFC 6238의 여섯 자리 코드. `offset`은 지금에서 30초씩 민 것이다. 서버가 앞뒤 한 칸을 받으므로 기다리지 않고 셋을 쓸 수 있다. */
function totp(secret: string, offset: number): string {
  const bits = Array.from(secret, (c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset))
  const mac = createHmac('sha1', key).update(counter).digest()
  return String((mac.readUInt32BE(mac.at(-1)! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** 지금 통하지 않는 코드. */
function otherCode(secret: string): string {
  const good = new Set([-2, -1, 0, 1, 2].map((offset) => totp(secret, offset)))
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((code) => !good.has(code))!
}
