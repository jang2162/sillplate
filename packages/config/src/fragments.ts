import { z } from 'zod'
import { parseKeyring, SecretBoxError } from './crypto.ts'
import { env, SAFE_MESSAGE } from './meta.ts'
import { normalizeTrustProxy, trustProxyProblems } from './trust-proxy.ts'

export type ConfigFragment = z.ZodObject<Record<string, z.ZodType>>

/** `"true"`/`"false"` 문자열만 받는다. `yes`·`1` 같은 값은 오타를 숨기므로 거부한다. */
export function booleanEnv(defaultValue: boolean) {
  return z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(defaultValue)
}

export const coreBase = z.object({
  DEPLOYMENT_MODE: env(z.enum(['selfhost', 'cloud']).default('selfhost'), {
    description: '배포 형태(selfhost 또는 cloud). 실행 중에 바뀌지 않는다.',
    public: 'deploymentMode',
  }),
  PUBLIC_URL: env(
    // localhost를 허용해야 하므로 z.httpUrl(도메인 강제)이 아니라 프로토콜만 제한한다.
    z.url({ protocol: /^https?$/ }).transform((v) => v.replace(/\/+$/, '')),
    {
      description: '외부에서 접속하는 주소. 링크·쿠키·OIDC 콜백·웹훅 생성에 쓴다.',
      public: 'publicUrl',
      example: 'https://app.example.com',
    },
  ),
  HOST: env(z.string().default('0.0.0.0'), { description: '서버가 바인딩할 주소.' }),
  PORT: env(z.coerce.number().int().min(1).max(65535).default(3000), { description: '서버가 듣는 포트(1~65535).' }),
  TRUST_PROXY: env(
    z
      .string()
      .superRefine((value, ctx) => {
        const problems = trustProxyProblems(value)
        if (problems.length > 0) ctx.addIssue({ code: 'custom', message: `${problems.join('. ')}.` })
      })
      .transform(normalizeTrustProxy)
      .optional(),
    {
      description:
        '신뢰할 프록시의 IP·대역(쉼표 구분, `loopback`·`linklocal`·`uniquelocal`도 된다). 실제 클라이언트 IP 판단(감사 로그, rate limit)에 쓴다. 모든 주소(`/0`)와 `true`, 홉 수는 받지 않는다.',
      example: '10.0.0.0/8,127.0.0.1',
    },
  ),
  LOG_LEVEL: env(z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'), {
    description: '로그 수준(fatal, error, warn, info, debug, trace).',
  }),
  LOG_FORMAT: env(z.enum(['json', 'pretty']).default('json'), { description: '로그 형식(json 또는 pretty).' }),
  TELEMETRY_DISABLED: env(booleanEnv(false), { description: 'true면 익명 사용 통계 전송을 끈다.' }),
})

export const encryptionConfig = z.object({
  SECRET_ENCRYPTION_KEYS: env(
    z.string().superRefine((value, ctx) => {
      try {
        parseKeyring(value)
      } catch (e) {
        // SecretBoxError 메시지만 키 원문을 담지 않는다고 보장되므로 load.ts가 그대로 보여 준다(SAFE_MESSAGE).
        if (e instanceof SecretBoxError) {
          ctx.addIssue({ code: 'custom', message: e.message, params: { [SAFE_MESSAGE]: true } })
        } else {
          ctx.addIssue({ code: 'custom', message: '키 목록을 검증할 수 없습니다.' })
        }
      }
    }),
    {
      description:
        'DB에 저장하는 비밀값을 암호화하는 키 목록(`id:base64 32바이트`, 쉼표 구분, 첫 키로 암호화). 키 만들기: `echo "k1:$(openssl rand -base64 32)"`',
      secret: true,
      example: 'k1:<base64 32바이트>',
    },
  ),
})

export type CoreBaseValues = z.output<typeof coreBase>
export type EncryptionValues = z.output<typeof encryptionConfig>
