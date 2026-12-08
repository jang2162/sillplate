import type * as HttpModule from 'node:http'
import { SpanKind } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startTelemetry } from '../src/index.ts'
import type { Telemetry } from '../src/index.ts'

describe('startTelemetry with an in-memory span processor', () => {
  const exporter = new InMemorySpanExporter()
  let telemetry: Telemetry
  beforeAll(async () => {
    telemetry = await startTelemetry({
      serviceName: 'svc',
      serviceVersion: '0.0.0',
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    })
  })
  afterAll(async () => {
    await telemetry.shutdown()
    await telemetry.shutdown()
  })

  it('records an http server span', async () => {
    // 계측은 startTelemetry가 훅을 등록한 뒤에 로드되는 모듈에만 걸리므로 그 뒤에 동적 import한다.
    const http: typeof HttpModule = await import('node:http')
    const server = http.createServer((_req, res) => res.end('ok'))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as { port: number }
    try {
      await new Promise<void>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/ping' }, (res) => {
            res.resume()
            res.on('end', resolve)
          })
          .on('error', reject)
      })
    } finally {
      await new Promise((r) => server.close(r))
    }
    await new Promise((r) => setTimeout(r, 50))
    expect(exporter.getFinishedSpans().some((s) => s.kind === SpanKind.SERVER)).toBe(true)
  })
})
