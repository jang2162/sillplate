import { problems, toProblemBody } from './problem.ts'

export type ReadinessCheck = { name: string; check(): Promise<void> }

export type CoreHttpOptions = {
  /** 첫 설정이 끝났는지처럼 DB를 읽어야 하는 값이 있으면 `async`로 준다. */
  publicConfig: () => Record<string, unknown> | Promise<Record<string, unknown>>
  readiness: ReadinessCheck[]
  /** 기본 2000 */
  readinessTimeoutMs?: number
}

export type CoreResponse = { status: number; headers: Record<string, string>; body: unknown }

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const PROBLEM_HEADERS = { 'Content-Type': 'application/problem+json' }

type CheckResult = 'ok' | 'failed' | 'timeout'

async function runCheck(c: ReadinessCheck, timeoutMs: number): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  const run = (async () => {
    await c.check()
    return 'ok' as const
  })().catch(() => 'failed' as const)
  try {
    return await Promise.race([run, timeout])
  } finally {
    clearTimeout(timer) // 남은 타이머가 프로세스 종료를 막지 않게 한다.
  }
}

export function createCoreHandlers(opts: CoreHttpOptions): {
  health(): CoreResponse
  ready(ctx?: { requestId?: string; typeBaseUrl?: string }): Promise<CoreResponse>
  config(): Promise<CoreResponse>
} {
  const timeoutMs = opts.readinessTimeoutMs ?? 2000
  return {
    health: () => ({ status: 200, headers: { ...JSON_HEADERS }, body: { status: 'ok' } }),

    async ready(ctx) {
      const results = await Promise.all(opts.readiness.map(async (c) => [c.name, await runCheck(c, timeoutMs)] as const))
      const checks = Object.fromEntries(results)
      if (results.every(([, r]) => r === 'ok')) {
        return { status: 200, headers: { ...JSON_HEADERS }, body: { status: 'ready', checks } }
      }
      const { status, body } = toProblemBody(problems.unavailable('One or more readiness checks failed.'), {
        requestId: ctx?.requestId ?? '',
        typeBaseUrl: ctx?.typeBaseUrl,
      })
      // requestId는 어댑터가 넘긴다. 없으면 빈 문자열을 싣지 않고 필드를 뺀다.
      if (!ctx?.requestId) delete (body as { requestId?: string }).requestId
      return { status, headers: { ...PROBLEM_HEADERS }, body: { ...body, checks } }
    },

    config: async () => ({ status: 200, headers: { ...JSON_HEADERS, 'Cache-Control': 'no-store' }, body: await opts.publicConfig() }),
  }
}
