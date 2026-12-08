import { describe, expect, it, vi } from 'vitest'
import { startTelemetry } from '../src/otel.ts'

// 훅 등록과 SDK를 가짜로 바꿔, 두 번 시작해도 ESM 훅이 한 번만 등록되는지 본다. 실제 훅을 두 번 걸면 모듈마다 두 번 감싼다.
const register = vi.hoisted(() => vi.fn())
vi.mock('node:module', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:module')>()), register }))
vi.mock('@opentelemetry/sdk-node', () => ({
  NodeSDK: class {
    start() {}
    async shutdown() {}
  },
}))
vi.mock('@opentelemetry/auto-instrumentations-node', () => ({ getNodeAutoInstrumentations: () => [] }))

describe('startTelemetry ESM hook', () => {
  it('registers the import-in-the-middle hook at most once per process', async () => {
    const processor = { onStart() {}, onEnd() {}, forceFlush: async () => {}, shutdown: async () => {} }
    const a = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', spanProcessors: [processor] })
    const b = await startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', spanProcessors: [processor] })
    expect(register).toHaveBeenCalledTimes(1)
    await a.shutdown()
    await b.shutdown()
  })
})
