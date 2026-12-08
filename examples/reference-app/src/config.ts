import { coreBase, encryptionConfig, env, loadConfig, mergeFragments } from '@sillplate/config'
import type { ConfigFragment } from '@sillplate/config'
import { dbConfig } from '@sillplate/db'
import { telemetryConfig } from '@sillplate/telemetry/config'
import { z } from 'zod'

export const coreFragments: ConfigFragment[] = [coreBase, encryptionConfig, dbConfig, telemetryConfig]

export const serviceConfig = z.object({
  REFAPP_GREETING: env(z.string().default('hello'), { description: '기준 앱 인사말', public: 'greeting' }),
})

export const schema: ConfigFragment = mergeFragments(coreFragments, serviceConfig)

export type AppConfig = {
  DEPLOYMENT_MODE: 'selfhost' | 'cloud'
  PUBLIC_URL: string
  HOST: string
  PORT: number
  TRUST_PROXY?: string
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'
  LOG_FORMAT: 'json' | 'pretty'
  TELEMETRY_DISABLED: boolean
  SECRET_ENCRYPTION_KEYS: string
  DATABASE_URL: string
  DATABASE_POOL_MAX: number
  MIGRATE_ON_START: boolean
  OTEL_EXPORTER_OTLP_ENDPOINT?: string
  OTEL_SERVICE_NAME?: string
  REFAPP_GREETING: string
}

/** 검증에 실패하면 `ConfigError`(모든 오류를 담는다). */
export function readConfig(source: Record<string, string | undefined>, onWarning?: (message: string) => void): AppConfig {
  // core 조각은 ConfigFragment로 타입이 지워져 값의 타입을 추론할 수 없다. 위 스키마와 같은 모양을 여기서 한 번 단언한다.
  return loadConfig({ core: coreFragments, service: serviceConfig, env: source, onWarning }) as unknown as AppConfig
}
