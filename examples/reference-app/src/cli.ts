import { parseArgs } from 'node:util'
import { text } from 'node:stream/consumers'
import { authGrants, authUsage, parseAuthCommand, runAuthCommand } from '@sillplate/auth'
import type { AuthCliIo, AuthCommand } from '@sillplate/auth'
import { composeEnvironment, ConfigError, formatConfigCheck } from '@sillplate/config'
import {
  assertMigrationsApplied,
  createDb,
  createProbeDb,
  getDbMode,
  getMigrationStatus,
  grantAppLogin,
  MigrationError,
  MigrationPendingError,
  runMigrations,
} from '@sillplate/db'
import type { DbMode } from '@sillplate/db'
import { createLogger } from '@sillplate/telemetry'
import pg from 'pg'
import { createAppAuth, SOURCES } from './auth.ts'
import { checkAppConfig, readConfig, schema } from './config.ts'
import type { AppConfig } from './config.ts'
import { buildServer } from './server.ts'

export type CliIo = {
  out(line: string): void
  err(line: string): void
  /** 표준 입력 전체. `config check --compose`만 읽는다. */
  stdin?(): Promise<string>
  /** `admin create`가 비밀번호를 묻는 법. 기본은 터미널에서 두 번 묻는다. */
  askNewPassword?: AuthCliIo['askNewPassword']
}

/** 테스트가 serve를 띄우고 닫을 수 있게 한다. 진입점은 넘기지 않는다(종료는 SIGTERM·SIGINT). */
export type ServeHooks = { stop?: AbortSignal; onListening?(url: string): void }

const COMMAND = 'reference-app'
const USAGE = [
  `사용법: ${COMMAND} [명령]`,
  '  serve           서버를 시작한다(기본)',
  '  migrate         마이그레이션을 적용한다',
  '  migrate status  DB 모드와 적용·남은 마이그레이션을 보여 준다',
  '  config check    설정을 검증하고 최종 값을 보여 준다(시크릿 가림)',
  '  config check --compose <서비스>',
  '                  표준 입력의 `docker compose config --format json`에서 그 서비스의 설정을 검증한다(배포 전 검사)',
  '  grant-app-login <로그인>',
  '                  서버 전용 DB 로그인에 권한을 준다. 주소에 비밀번호가 없고 PGPASSWORD가 있으면 로그인도 만든다',
  ...authUsage,
]

class UsageError extends Error {}

type Command =
  | { name: 'serve' | 'migrate' | 'migrate status' }
  | { name: 'config check'; compose?: string }
  | { name: 'grant-app-login'; login: string }
  | { name: 'auth'; command: AuthCommand }

function parseCommand(argv: string[]): Command {
  let positionals: string[]
  let compose: string | undefined
  // 로그인 명령의 옵션(`--reset-2fa`)은 그 패키지가 읽는다.
  const auth = parseAuthCommand(argv)
  if (auth) return { name: 'auth', command: auth }
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: { compose: { type: 'string' } } })
    positionals = parsed.positionals
    compose = parsed.values.compose
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e))
  }
  const joined = positionals.join(' ')
  if (joined === 'config check') return { name: joined, compose }
  if (compose !== undefined) throw new UsageError('--compose는 config check에서만 씁니다.')
  if (joined === '') return { name: 'serve' }
  if (joined === 'serve' || joined === 'migrate' || joined === 'migrate status') return { name: joined }
  if (positionals[0] === 'grant-app-login' && positionals[1] && positionals.length === 2) {
    return { name: 'grant-app-login', login: positionals[1] }
  }
  throw new UsageError(`알 수 없는 명령입니다: ${joined}`)
}

/** 종료 코드: 성공 0, 설정·마이그레이션 오류 1, 사용법 오류 2. 자식 프로세스 없이 테스트할 수 있게 env와 출력을 인자로 받는다. */
export async function runCli(argv: string[], env: Record<string, string | undefined>, io: CliIo, hooks: ServeHooks = {}): Promise<number> {
  let command: Command
  try {
    command = parseCommand(argv)
  } catch (e) {
    if (!(e instanceof UsageError)) throw e
    io.err(e.message)
    for (const line of USAGE) io.err(line)
    return 2
  }

  try {
    if (command.name === 'config check') {
      return command.compose === undefined ? await configCheck(env, io) : await composeCheck(command.compose, io)
    }
    const config = readConfig(env, (m) => io.err(`경고: ${m}`))
    if (command.name === 'migrate') return await migrate(config, io)
    if (command.name === 'migrate status') return await migrateStatus(config, io)
    if (command.name === 'grant-app-login') return await grantLogin(config, command.login, env, io)
    if (command.name === 'auth') return await authCommand(config, command.command, io)
    return await serve(config, io, hooks)
  } catch (e) {
    // 사람이 고칠 수 있는 오류는 메시지 그대로 보여 준다. ConfigError·MigrationError는 시크릿 원문을 담지 않는다.
    if (e instanceof ConfigError || e instanceof MigrationError || e instanceof MigrationPendingError) {
      io.err(e.message)
      return 1
    }
    io.err(`오류: ${e instanceof Error ? e.message : String(e)}`)
    return 1
  }
}

function lines(text: string): string[] {
  return text.replace(/\n$/, '').split('\n')
}

const describeMode = (mode: DbMode | null) => mode ?? '정해지지 않음(마이그레이션 전)'

/** 배포 전 검사. 합친 설정에는 시크릿이 있어 표준 입력으로만 받는다. DB에는 붙지 않는다. */
async function composeCheck(service: string, io: CliIo): Promise<number> {
  const { env, unread } = composeEnvironment((await io.stdin?.()) ?? '', service)
  const { text: report, exitCode } = formatConfigCheck(checkAppConfig(env, unread), schema)
  for (const line of lines(report)) (exitCode === 0 ? io.out : io.err)(line)
  return exitCode
}

async function configCheck(env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const result = checkAppConfig(env)
  const { text: report, exitCode } = formatConfigCheck(result, schema)
  for (const line of lines(report)) (exitCode === 0 ? io.out : io.err)(line)
  if (result.ok) io.out(`DB 모드: ${await probeDbMode(String(result.values.DATABASE_URL))}`)
  return exitCode
}

/** 3초 안에 닿지 않으면 연결 실패로 본다. 설정 확인의 종료 코드에는 영향을 주지 않는다. */
async function probeDbMode(url: string): Promise<string> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000, query_timeout: 3000 })
  // 연결이 끊긴 뒤의 오류 이벤트가 프로세스를 죽이지 않게 한다.
  client.on('error', () => undefined)
  try {
    await client.connect()
    return describeMode(await getDbMode(client))
  } catch {
    return '확인 못 함(연결 실패)'
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function migrate(config: AppConfig, io: CliIo): Promise<number> {
  const handle = createDb(config)
  try {
    await runMigrations({ pool: handle.pool, sources: SOURCES, log: io.out })
    return 0
  } finally {
    await handle.close()
  }
}

/**
 * 비밀번호는 주소에 없을 때만 `PGPASSWORD`에서 받는다. 로그인 둘이 비밀번호 하나를 쓰는 compose가 이렇게 준다.
 * 주소에 비밀번호가 있는 설치는 로그인마다 따로 정한 것이므로 앱 로그인의 비밀번호를 건드리지 않는다.
 */
async function grantLogin(config: AppConfig, login: string, env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const password = new URL(config.DATABASE_URL).password === '' ? env.PGPASSWORD : undefined
  const handle = createDb(config)
  try {
    // 기준 앱에는 자기 테이블이 없다. 서비스는 마이그레이션 기록 테이블을 여기에 더한다.
    await grantAppLogin({ pool: handle.pool, login, password, grants: authGrants })
    io.out(`DB 로그인 ${login}에 권한을 주었습니다${password ? '(비밀번호도 맞춤)' : ''}.`)
    return 0
  } finally {
    await handle.close()
  }
}

async function migrateStatus(config: AppConfig, io: CliIo): Promise<number> {
  const handle = createDb(config)
  try {
    const mode = await getDbMode(handle.pool)
    const { applied, pending, ahead } = await getMigrationStatus({ pool: handle.pool, sources: SOURCES })
    io.out(`DB 모드: ${describeMode(mode)}`)
    io.out(`적용: ${applied.length}건`)
    if (pending.length === 0) {
      io.out('남은 파일: 없음')
    } else {
      io.out(`남은 파일 ${pending.length}건:`)
      for (const p of pending) io.out(`  - ${p.package} ${p.name}`)
    }
    // 앞 버전으로 되돌렸거나 배포 중이다. 앱은 뜨지만 이 버전의 migrate는 거부한다(ADR-0005 「앞 버전의 앱과 새 스키마」).
    if (ahead.length > 0) {
      io.out(`이 버전이 모르는 적용 ${ahead.length}건(더 새로운 버전이 적용함):`)
      for (const p of ahead) io.out(`  - ${p.package} ${p.name}`)
    }
    return 0
  } finally {
    await handle.close()
  }
}

/** `setup key`, `admin …`. 키와 링크는 표준 출력에만 쓴다. */
async function authCommand(config: AppConfig, command: AuthCommand, io: CliIo): Promise<number> {
  const handle = createDb(config)
  try {
    await assertMigrationsApplied({ pool: handle.pool, sources: SOURCES, command: `${COMMAND} migrate` })
    return await runAuthCommand(createAppAuth(config, handle.pool, io.err), command, io)
  } finally {
    await handle.close()
  }
}

/** SIGTERM·SIGINT(또는 hooks.stop)를 받으면 서버 → DB 풀 순서로 닫고 0을 돌려준다. 텔레메트리는 진입점이 마지막에 닫는다. */
async function serve(config: AppConfig, io: CliIo, hooks: ServeHooks): Promise<number> {
  const logger = createLogger({ level: config.LOG_LEVEL, format: config.LOG_FORMAT, name: COMMAND })
  const handle = createDb(config, {
    onError: (err) => logger.warn(`database connection lost: ${err.message}`),
    connectionTimeoutMs: 15_000,
  })
  const probe = createProbeDb(config)
  const closeDb = () => Promise.all([handle.close(), probe.close()])
  // 시작(마이그레이션 포함) 중에 온 종료 신호도 받아 두었다가 시작이 끝나면 정리하고 나간다. 핸들러가 없으면 기본 동작으로 즉시 죽는다.
  // 마이그레이션 잠금을 기다리는 중의 SIGTERM도 시작이 끝날 때까지 보류되고, 두 번째 신호는 즉시 종료한다.
  const stopped = waitForStop(hooks.stop)
  let app: Awaited<ReturnType<typeof buildServer>> | undefined
  let url: string
  try {
    if (config.MIGRATE_ON_START) {
      await runMigrations({ pool: handle.pool, sources: SOURCES, log: (line) => logger.info(line) })
    } else {
      await assertMigrationsApplied({ pool: handle.pool, sources: SOURCES, command: `${COMMAND} migrate` })
    }
    const mode = await getDbMode(handle.pool)
    logger.info({ dbMode: mode }, `DB 모드: ${describeMode(mode)}`)
    const auth = createAppAuth(config, handle.pool, (message) => logger.warn(message))
    app = await buildServer({ config, auth, probe: probe.pool, logger })
    url = await app.listen({ host: config.HOST, port: config.PORT })
    // 포트를 잡은 뒤에 낸다. 먼저 내면 뜨지 못한 서버가 도는 서버의 키를 무효로 만든다.
    // 로거를 거치지 않는다. 키가 로그를 모으는 곳과 트레이스로 나가면 안 된다.
    await auth.announceSetup(io.out)
  } catch (e) {
    stopped.dispose()
    try {
      await app?.close()
    } finally {
      await closeDb()
    }
    throw e
  }

  hooks.onListening?.(url)
  const reason = await stopped.promise
  logger.info({ reason }, '종료 신호를 받아 서버를 닫습니다')
  try {
    await app.close()
  } finally {
    await closeDb()
  }
  return 0
}

function waitForStop(abort?: AbortSignal): { promise: Promise<string>; dispose(): void } {
  let dispose = () => {}
  const promise = new Promise<string>((resolve) => {
    // 이미 중단된 신호는 abort 이벤트가 다시 오지 않는다.
    if (abort?.aborted) return resolve('abort')
    const onSignal = (sig: NodeJS.Signals) => {
      dispose()
      resolve(sig)
    }
    const onAbort = () => {
      dispose()
      resolve('abort')
    }
    // 두 번째 신호는 기본 동작(즉시 종료)으로 돌아가게 첫 신호에서 모두 뗀다.
    dispose = () => {
      process.off('SIGTERM', onSignal)
      process.off('SIGINT', onSignal)
      abort?.removeEventListener('abort', onAbort)
    }
    process.on('SIGTERM', onSignal)
    process.on('SIGINT', onSignal)
    abort?.addEventListener('abort', onAbort, { once: true })
  })
  return { promise, dispose: () => dispose() }
}

if (import.meta.main) {
  // --import로 이미 실행된 instrument와 같은 모듈 인스턴스다. --import 없이 띄우면 여기서 늦게 시작된다(자동 계측 일부 누락).
  const { telemetry } = await import('./instrument.ts')
  const code = await runCli(process.argv.slice(2), process.env, {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    stdin: () => text(process.stdin),
  })
  await telemetry.shutdown()
  process.exitCode = code
}
