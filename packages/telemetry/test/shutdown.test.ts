import { vi, describe, expect, it } from 'vitest'
import { startTelemetry } from '../src/index.ts'

// 전역 트레이서 공급자를 따로 쓰도록 파일을 분리한다.
describe('shutdown', () => {
  it('never rejects when the collector is unreachable, reports instead, and is idempotent', async () => {
    const onError = vi.fn()
    const t = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', endpoint: 'http://127.0.0.1:1', onError })
    const { trace } = await import('@opentelemetry/api')
    trace.getTracer('x').startSpan('s').end()
    await expect(t.shutdown()).resolves.toBeUndefined()
    await expect(t.shutdown()).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalled()
  }, 30_000)
})
