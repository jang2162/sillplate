import { env } from '@sillplate/config'
import { z } from 'zod'

const MIN_SECRET = 32

// 배포 전 검사와 설정 문서가 Better Auth를 불러오지 않게 서브패스 `@sillplate/auth/config`로도 낸다.
export const authConfig = z.object({
  AUTH_SECRET: env(z.string().min(MIN_SECRET), {
    description:
      '로그인 쿠키에 서명하는 비밀 키(32글자 이상). 로그인에 쓰는 값이 아니다. 바꾸면 모두 다시 로그인한다. 만들기: `openssl rand -base64 32`',
    secret: true,
    // 예시를 그대로 두면 검증에 걸리도록 32글자보다 짧게 둔다.
    example: '<openssl rand -base64 32>',
    rule: `${MIN_SECRET}글자 이상이어야 합니다. 만들기: openssl rand -base64 32`,
  }),
})

export type AuthValues = z.output<typeof authConfig>
