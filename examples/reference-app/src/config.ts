import { checkConfig, ConfigError, coreBase, encryptionConfig, env, mergeFragments } from '@sillplate/config'
import type { CheckResult, ConfigFragment, CoreBaseValues, EncryptionValues } from '@sillplate/config'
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

/** 이름이 바뀐 변수(옛 이름 → 새 이름). 배포 전 검사가 이것을 찾는지 `scripts/smoke.sh`가 본다. */
const renamed = { REFAPP_HELLO: 'REFAPP_GREETING' }

/** compose만 읽지만 `.env`에 적으면 컨테이너에도 들어오는 이름. */
const ignore = ['REFAPP_HOST_PORT']

/** 서버가 뜰 때와 배포 전 검사가 같은 규칙을 쓴다. `skip`은 배포 전 검사가 읽지 못하는 변수다. */
export function checkAppConfig(source: Record<string, string | undefined>, skip: string[] = []): CheckResult<typeof serviceConfig> {
  // 조직 기능이 아직 없다. cloud로 띄우면 모든 고객의 데이터가 기본 조직 하나에 모인다.
  return checkConfig({ core: coreFragments, service: serviceConfig, env: source, renamed, ignore, skip, selfhostOnly: true })
}

/** 검증에 실패하면 `ConfigError`(모든 오류를 담는다). */
export function readConfig(source: Record<string, string | undefined>, onWarning?: (message: string) => void): AppConfig {
  const result = checkAppConfig(source)
  for (const warning of result.warnings) onWarning?.(warning)
  if (!result.ok) throw new ConfigError(result.issues)
  // 결과의 타입은 서비스 조각만 안다. coreFragments에 넣은 조각과 AppConfig의 타입을 함께 고친다.
  return result.values as AppConfig
}
