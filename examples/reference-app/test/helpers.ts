import { randomBytes } from 'node:crypto'

/** 필수 설정만 채운 환경. 로그는 경고 이상만 남겨 테스트 출력을 조용히 한다. */
export function validEnv(databaseUrl: string): Record<string, string> {
  return {
    PUBLIC_URL: 'https://ref.example.test',
    DATABASE_URL: databaseUrl,
    AUTH_SECRET: randomBytes(32).toString('base64'),
    SECRET_ENCRYPTION_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    TRUST_PROXY: '10.0.0.0/8',
    LOG_LEVEL: 'warn',
  }
}

export function captureIo() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } }
}

/** 비어 있는 포트를 하나 고른다. PORT 설정은 0을 받지 않으므로 serve 테스트가 미리 고른다. */
export async function freePort(): Promise<number> {
  const { createServer } = await import('node:net')
  const srv = createServer()
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const { port } = srv.address() as { port: number }
  await new Promise((r) => srv.close(r))
  return port
}
