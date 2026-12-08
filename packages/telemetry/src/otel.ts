import { register } from 'node:module'
import type { SpanProcessor } from '@opentelemetry/sdk-trace'

// 이 파일은 pino 등 계측 대상 모듈을 import하지 않는다. instrument.ts가 훅을 먼저 등록하고 나머지를 뒤에 불러야 하기 때문이다.
// SDK도 정적으로 import하지 않는다(no-op 경로가 아무것도 로드하지 않게).

export type TelemetryOptions = {
  serviceName: string
  serviceVersion: string
  endpoint?: string
  disabled?: boolean
  spanProcessors?: SpanProcessor[]
  /** shutdown 중 내보내기 실패를 보고한다. 기본은 console.error. shutdown은 절대 reject하지 않는다. */
  onError?: (err: unknown) => void
}

export type Telemetry = { shutdown(): Promise<void> }

const NOOP: Telemetry = { shutdown: async () => {} }

// 훅은 프로세스 전역이다. 두 번 등록하면 이후 모듈이 두 번 감싸지므로 한 번만 건다.
let hookRegistered = false

export function shouldEnable(opts: Omit<TelemetryOptions, 'onError'>): boolean {
  if (opts.disabled) return false
  return Boolean(opts.endpoint) || (opts.spanProcessors?.length ?? 0) > 0
}

/** OTLP/HTTP는 신호별 URL을 그대로 쓰므로 기본 주소 뒤에 경로를 붙인다(주소의 경로는 보존). */
export function tracesUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, '')}/v1/traces`
}

/**
 * 계측 대상 모듈(http 등)을 import하기 전에 `await`한다. endpoint도 spanProcessors도 없거나 disabled면 아무것도 로드하지 않는다.
 * ESM 계측을 위해 import-in-the-middle 훅을 등록한다(`createAddHookMessageChannel`은 OTel의 `{ internals: true }`와 맞지 않아 전체 훅을 쓴다).
 */
export async function startTelemetry(opts: TelemetryOptions): Promise<Telemetry> {
  if (!shouldEnable(opts)) return NOOP

  if (!hookRegistered) {
    register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)
    hookRegistered = true
  }
  const [{ NodeSDK }, { getNodeAutoInstrumentations }, { resourceFromAttributes }, semconv] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/auto-instrumentations-node'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/semantic-conventions'),
  ])

  const spanProcessors = [...(opts.spanProcessors ?? [])]
  if (opts.endpoint) {
    const [{ OTLPTraceExporter }, { BatchSpanProcessor }] = await Promise.all([
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/sdk-trace'),
    ])
    spanProcessors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: tracesUrl(opts.endpoint) }) }))
  }
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [semconv.ATTR_SERVICE_NAME]: opts.serviceName,
      [semconv.ATTR_SERVICE_VERSION]: opts.serviceVersion,
    }),
    spanProcessors,
    instrumentations: [getNodeAutoInstrumentations({ '@opentelemetry/instrumentation-fs': { enabled: false } })],
  })
  sdk.start()

  const report = opts.onError ?? ((err: unknown) => console.error('telemetry shutdown failed', err))
  let stopping: Promise<void> | undefined
  return {
    shutdown: () =>
      (stopping ??= sdk.shutdown().catch((err: unknown) => {
        report(err)
      })),
  }
}
