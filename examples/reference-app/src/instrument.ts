import { readFileSync } from 'node:fs'
import { checkConfig } from '@sillplate/config'
import { telemetryConfig } from '@sillplate/telemetry/config'
import { startTelemetry } from '@sillplate/telemetry/otel'

// `node --import ./dist/instrument.js`로 앱보다 먼저 실행된다. 계측 대상(pino, http, pg 등)을 여기서 불러오면
// 훅이 걸리기 전에 로드되므로 텔레메트리 변수만 읽는다(ADR-0008 「텔레메트리 시작과 OpenTelemetry 버전」). 루트 `@sillplate/telemetry`는 pino를 불러오므로 쓰지 않는다.
// 값이 틀려도 여기서는 텔레메트리 없이 넘어간다. 오류 보고는 cli의 전체 설정 검증이 한다.
const result = checkConfig({ core: [telemetryConfig] })
const values = result.ok ? (result.values as { OTEL_EXPORTER_OTLP_ENDPOINT?: string; OTEL_SERVICE_NAME?: string }) : {}
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string }

export const telemetry = await startTelemetry({
  serviceName: values.OTEL_SERVICE_NAME ?? pkg.name,
  serviceVersion: pkg.version,
  endpoint: values.OTEL_EXPORTER_OTLP_ENDPOINT,
})
