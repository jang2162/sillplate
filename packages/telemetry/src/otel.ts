import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { NodeSDK } from '@opentelemetry/sdk-node'
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace'
import type { SpanProcessor } from '@opentelemetry/sdk-trace'
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions'

export type TelemetryOptions = {
  serviceName: string
  serviceVersion: string
  endpoint?: string
  disabled?: boolean
  spanProcessors?: SpanProcessor[]
}

export type Telemetry = { shutdown(): Promise<void> }

const NOOP: Telemetry = { shutdown: async () => {} }

/**
 * 계측 대상 모듈(http 등)을 import하기 전에 불러야 한다. endpoint도 spanProcessors도 없거나 disabled면
 * NodeSDK를 만들지 않는다(기본 OTLP 주소로 접속 실패 로그를 쏟지 않게).
 */
export function startTelemetry(opts: TelemetryOptions): Telemetry {
  const extra = opts.spanProcessors ?? []
  if (opts.disabled || (!opts.endpoint && extra.length === 0)) return NOOP

  const spanProcessors = [...extra]
  if (opts.endpoint) {
    // 신호별 URL은 그대로 쓰므로 표준 규칙대로 기본 주소 뒤에 경로를 붙인다.
    const url = `${opts.endpoint.replace(/\/+$/, '')}/v1/traces`
    spanProcessors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url }) }))
  }
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: opts.serviceName, [ATTR_SERVICE_VERSION]: opts.serviceVersion }),
    spanProcessors,
    instrumentations: [getNodeAutoInstrumentations({ '@opentelemetry/instrumentation-fs': { enabled: false } })],
  })
  sdk.start()

  let stopping: Promise<void> | undefined
  return { shutdown: () => (stopping ??= sdk.shutdown()) }
}
