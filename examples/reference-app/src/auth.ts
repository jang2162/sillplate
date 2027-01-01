import { authSource, createAuth } from '@sillplate/auth'
import type { Auth } from '@sillplate/auth'
import { coreDbSource } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import type { AppConfig } from './config.ts'

/** core 마이그레이션. 이 순서로 돈다. */
export const SOURCES = [coreDbSource, authSource]

/** 서버와 명령(`setup key`, `admin …`)이 같은 것을 쓴다. */
export function createAppAuth(config: AppConfig, pool: DbHandle['pool'], onWarning: (message: string) => void): Auth {
  return createAuth({
    pool,
    config,
    service: { name: 'reference-app', command: 'reference-app' },
    secondFactor: { encryptionKeys: config.SECRET_ENCRYPTION_KEYS },
    onWarning,
  })
}
