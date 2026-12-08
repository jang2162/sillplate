import { env } from '@sillplate/config'
import type { ConfigFragment } from '@sillplate/config'
import { z } from 'zod'

// 이름은 OpenTelemetry 표준을 그대로 쓴다(ADR-0004 「환경 변수 이름 규칙」). 접두어를 붙이면 다른 OTel 도구와 설정이 갈린다.
export const telemetryConfig: ConfigFragment = z.object({
  OTEL_EXPORTER_OTLP_ENDPOINT: env(z.url().optional(), {
    description: 'OTLP 수집기 주소. 비우면 트레이스를 내보내지 않는다.',
    example: 'http://localhost:4318',
  }),
  OTEL_SERVICE_NAME: env(z.string().min(1).optional(), { description: '트레이스에 표시할 서비스 이름.' }),
})
