import { createRequire } from 'node:module'
import type * as HttpModule from 'node:http'
import { SpanKind } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace'
import { afterAll, describe, expect, it } from 'vitest'
import { startTelemetry } from '../src/index.ts'

describe('startTelemetry', () => {
  it('without endpoint is a no-op', async () => {
    const t = startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0' })
    await t.shutdown()
    await t.shutdown()
    const disabled = startTelemetry({ serviceName: 'svc', serviceVersion: '0.0.0', endpoint: 'http://127.0.0.1:1', disabled: true })
    await disabled.shutdown()
  })

  describe('with an in-memory span processor', () => {
    const exporter = new InMemorySpanExporter()
    const telemetry = startTelemetry({
      serviceName: 'svc',
      serviceVersion: '0.0.0',
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    })
    afterAll(async () => {
      await telemetry.shutdown()
      await telemetry.shutdown()
    })

    it('records an http server span', async () => {
      // 계측(require-in-the-middle)은 startTelemetry 뒤의 require만 가로챈다. ESM import로는 훅이 걸리지 않는다
      // (실제 앱은 --import 로 import-in-the-middle 훅을 등록한다).
      const http = createRequire(import.meta.url)('node:http') as typeof HttpModule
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
})
