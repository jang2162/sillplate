import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createDb, grantAppLogin } from '@sillplate/db'
import { authGrants } from '@sillplate/auth'
import { createTestAppLogin, createTestDatabase, startPostgres } from '@sillplate/testing'
import { checkSetupContract } from '@sillplate/testing/setup-contract'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { captureIo, freePort, validEnv } from './helpers.ts'

// 배포한 것과 같게 띄운다: 프로세스를 따로 두고, 텔레메트리 훅을 먼저 걸고, 슈퍼유저가 아닌 DB 로그인으로 접속한다.
const APP = new URL('../', import.meta.url)
const node = (args: string[], env: Record<string, string>) =>
  spawn(process.execPath, ['--conditions=@sillplate/source', '--import', './src/instrument.ts', './src/cli.ts', ...args], {
    cwd: APP,
    env,
  })

let postgres: Awaited<ReturnType<typeof startPostgres>>
const collector = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk))
  request.on('end', () => {
    exported.push(Buffer.concat(chunks))
    response.end()
  })
})
const exported: Buffer[] = []
const children: ChildProcess[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve))
}, 180_000)
afterAll(async () => {
  for (const child of children) child.kill('SIGKILL')
  collector.close()
  await postgres?.stop()
})

const output = (child: ChildProcess) => {
  const text = { out: '', err: '' }
  child.stdout!.on('data', (chunk) => (text.out += chunk))
  child.stderr!.on('data', (chunk) => (text.err += chunk))
  return text
}
const exit = (child: ChildProcess) => new Promise<number | null>((resolve) => child.once('close', resolve))

it('the running app keeps the first-setup contract and exports no secret', async () => {
  const url = await createTestDatabase(postgres.url)
  expect(await runCli(['migrate'], validEnv(url), captureIo().io)).toBe(0)
  const login = await createTestAppLogin(url)
  const owner = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 1 })
  await grantAppLogin({ pool: owner.pool, login: login.role, grants: authGrants })
  await owner.close()

  const port = await freePort()
  const env: Record<string, string> = {
    ...validEnv(login.url),
    LOG_LEVEL: 'trace',
    HOST: '127.0.0.1',
    PORT: String(port),
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
  }
  const server = node(['serve'], env)
  children.push(server)
  const log = output(server)
  const stopped = exit(server)
  for (let i = 0; i < 200 && !log.out.includes('새 키 발급'); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  expect(log.out, log.err).toContain('새 키 발급: reference-app setup key')

  const secrets: string[] = []
  const checked = await checkSetupContract({
    baseUrl: `http://127.0.0.1:${port}`,
    publicUrl: env.PUBLIC_URL!,
    readLog: () => log.out + log.err,
    run: async (args) => {
      const child = node(args, { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: '' })
      const text = output(child)
      if ((await exit(child)) !== 0) throw new Error(text.err)
      secrets.push(...(text.out.match(/[0-9A-Z]{5}(-[0-9A-Z]{5}){3}/g) ?? []))
      return text.out
    },
    protectedPaths: ['/api/v1/hello'],
  })
  expect(checked).toContain('2단계 인증을 켜면 비밀번호만으로 열리지 않는다')
  expect(checked).toContain('로그인 방식을 바꾸면 도는 서버가 따른다')
  expect(checked.length).toBeGreaterThanOrEqual(21)

  // 트레이스는 끝날 때 모두 나간다.
  server.kill('SIGTERM')
  expect(await stopped).toBe(0)
  const traces = Buffer.concat(exported).toString('latin1')
  expect(traces).toContain('/api/auth/setup')
  secrets.push(...(log.out.match(/[0-9A-Z]{5}(-[0-9A-Z]{5}){3}/g) ?? []))
  expect(new Set(secrets).size).toBe(5)
  // 인증 앱의 비밀값과 복구 코드. 값은 계약 시험만 알아 꼴로 찾는다.
  expect(traces).toContain('/api/auth/totp')
  expect(traces).not.toMatch(/otpauth:|[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){2}/)
  const passwords = ['첫설정계약 비밀번호 one', '첫설정계약 비밀번호 two', '첫설정계약 비밀번호 three'].map((p) =>
    Buffer.from(p).toString('latin1'),
  )
  for (const secret of [...secrets, ...secrets.map((s) => s.replaceAll('-', '')), ...passwords]) expect(traces.includes(secret)).toBe(false)
}, 120_000)
