import { randomBytes } from 'node:crypto'

/** 필수 설정만 채운 환경. 로그는 경고 이상만 남겨 테스트 출력을 조용히 한다. */
export function validEnv(databaseUrl: string): Record<string, string> {
  return {
    PUBLIC_URL: 'https://ref.example.test',
    DATABASE_URL: databaseUrl,
    SECRET_ENCRYPTION_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    LOG_LEVEL: 'warn',
  }
}

export function captureIo() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } }
}
