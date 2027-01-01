import { fileURLToPath } from 'node:url'
import type { AppLoginGrant, MigrationSource } from '@sillplate/db'

/** `runMigrations`의 `sources`에서 `coreDbSource` 바로 뒤에 둔다. */
export const authSource: MigrationSource = {
  name: '@sillplate/auth',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
  major: 0,
}

/** 앱 전용 DB 로그인에 줄 권한. `grantAppLogin`의 `grants`에 펼쳐 넣는다. */
export const authGrants: AppLoginGrant[] = [
  {
    tables: [
      'core."user"',
      'core.session',
      'core.account',
      'core.verification',
      'core.one_time_link',
      'core.organization',
      'core.totp',
      'core.recovery_code',
      'core.passkey',
      'core.used_challenge',
    ],
    privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  // 어느 조직에 속하는지 알아야 조직을 정할 수 있다.
  { tables: ['core.member'], privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], beforeOrg: true },
  { tables: ['core.instance'], privileges: ['SELECT', 'UPDATE'] },
]
