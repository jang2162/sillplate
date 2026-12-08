import { trace } from '@opentelemetry/api'
import type { ProxyTracerProvider } from '@opentelemetry/api'
import { describe, expect, it } from 'vitest'
import { shouldEnable, startTelemetry, tracesUrl } from '../src/otel.ts'

// 전역 트레이서 공급자를 건드리므로 이 파일은 SDK를 켜는 otel.test.ts와 분리한다(vitest는 파일마다 워커를 쓴다).
describe('startTelemetry no-op', () => {
  it('leaves the global tracer provider untouched without endpoint or processors', async () => {
    const t = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0' })
    const delegate = (trace.getTracerProvider() as ProxyTracerProvider).getDelegate()
    expect(delegate.constructor.name).toBe('NoopTracerProvider')
    await t.shutdown()
    await t.shutdown()
  })

  it('stays a no-op when disabled even with an endpoint', async () => {
    const t = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', endpoint: 'http://127.0.0.1:1', disabled: true })
    expect((trace.getTracerProvider() as ProxyTracerProvider).getDelegate().constructor.name).toBe('NoopTracerProvider')
    await t.shutdown()
  })
})

describe('shouldEnable', () => {
  const base = { serviceName: 's', serviceVersion: '1' }
  it('is false without endpoint and processors', () => expect(shouldEnable(base)).toBe(false))
  it('is false when disabled', () => expect(shouldEnable({ ...base, endpoint: 'http://x', disabled: true })).toBe(false))
  it('is true with an endpoint', () => expect(shouldEnable({ ...base, endpoint: 'http://x' })).toBe(true))
  it('is true with processors only', () => expect(shouldEnable({ ...base, spanProcessors: [{} as never] })).toBe(true))
  it('is false for an empty processor list', () => expect(shouldEnable({ ...base, spanProcessors: [] })).toBe(false))
})

describe('tracesUrl', () => {
  it('appends the signal path', () => expect(tracesUrl('http://c:4318')).toBe('http://c:4318/v1/traces'))
  it('drops trailing slashes', () => expect(tracesUrl('http://c:4318//')).toBe('http://c:4318/v1/traces'))
  it('keeps a base path', () => expect(tracesUrl('https://h/otlp')).toBe('https://h/otlp/v1/traces'))
  it('keeps a base path with a trailing slash', () => expect(tracesUrl('https://h/otlp/')).toBe('https://h/otlp/v1/traces'))
})
