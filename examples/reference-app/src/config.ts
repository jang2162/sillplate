import { coreBase, encryptionConfig, env, loadConfig, mergeFragments } from '@sillplate/config'
import type { ConfigFragment, CoreBaseValues, EncryptionValues } from '@sillplate/config'
import { dbConfig } from '@sillplate/db'
import type { DbValues } from '@sillplate/db'
import { telemetryConfig } from '@sillplate/telemetry/config'
import type { TelemetryValues } from '@sillplate/telemetry/config'
import { z } from 'zod'

export const coreFragments: ConfigFragment[] = [coreBase, encryptionConfig, dbConfig, telemetryConfig]

export const serviceConfig = z.object({
  REFAPP_GREETING: env(z.string().default('hello'), { description: '기준 앱 인사말', public: 'greeting' }),
})

export const schema: ConfigFragment = mergeFragments(coreFragments, serviceConfig)

export type AppConfig = z.output<typeof serviceConfig> & CoreBaseValues & EncryptionValues & DbValues & TelemetryValues

/** 검증에 실패하면 `ConfigError`(모든 오류를 담는다). */
export function readConfig(source: Record<string, string | undefined>, onWarning?: (message: string) => void): AppConfig {
  // loadConfig는 서비스 조각의 타입만 안다. coreFragments에 넣은 조각과 AppConfig의 타입을 함께 고친다.
  return loadConfig({ core: coreFragments, service: serviceConfig, env: source, onWarning }) as AppConfig
}
