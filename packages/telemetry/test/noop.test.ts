import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shouldEnable, startTelemetry, tracesUrl } from '../src/otel.ts'

// SDK 모듈이 불러와지거나 NodeSDK가 만들어지면 no-op이 아니다. 전역 트레이서 공급자 대신 이것을 직접 센다.
const sdk = vi.hoisted(() => ({ loads: 0, constructed: 0 }))
vi.mock('@opentelemetry/sdk-node', () => {
  sdk.loads++
  return {
    NodeSDK: class {
      constructor() {
        sdk.constructed++
      }
      start() {}
      async shutdown() {}
    },
  }
})

describe('startTelemetry no-op', () => {
  beforeEach(() => {
    sdk.loads = 0
    sdk.constructed = 0
  })

  it('neither loads nor constructs the SDK without endpoint or processors', async () => {
    const t = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0' })
    expect(sdk).toEqual({ loads: 0, constructed: 0 })
    await t.shutdown()
    await t.shutdown()
  })

  it('stays a no-op when disabled even with an endpoint', async () => {
    const t = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', endpoint: 'http://127.0.0.1:1', disabled: true })
    expect(sdk).toEqual({ loads: 0, constructed: 0 })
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
