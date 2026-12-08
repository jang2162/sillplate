import { booleanEnv, env } from '@sillplate/config'
import type { ConfigFragment } from '@sillplate/config'
import { z } from 'zod'

export const dbConfig: ConfigFragment = z.object({
  DATABASE_URL: env(z.string().min(1), {
    description: 'PostgreSQL 접속 URL. 비밀번호를 담는다.',
    secret: true,
    example: 'postgres://app:<password>@localhost:5432/app',
  }),
  DATABASE_POOL_MAX: env(z.coerce.number().int().min(1).default(10), {
    description: 'DB 연결 풀의 최대 연결 수.',
  }),
  MIGRATE_ON_START: env(booleanEnv(false), {
    description: 'true면 시작할 때 마이그레이션을 먼저 실행한다. 기본은 별도 migrate 단계.',
  }),
})
