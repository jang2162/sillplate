import { parseArgs } from 'node:util'
import { checkConfig, ConfigError, formatConfigCheck } from '@sillplate/config'
import {
  assertMigrationsApplied,
  coreDbSource,
  createDb,
  getDbMode,
  getMigrationStatus,
  MigrationError,
  MigrationPendingError,
  runMigrations,
} from '@sillplate/db'
import type { DbMode } from '@sillplate/db'
import { createLogger } from '@sillplate/telemetry'
import pg from 'pg'
import { coreFragments, readConfig, schema, serviceConfig } from './config.ts'
import type { AppConfig } from './config.ts'
import { buildServer } from './server.ts'

export type CliIo = { out(line: string): void; err(line: string): void }

/** 테스트가 serve를 띄우고 닫을 수 있게 한다. 진입점은 넘기지 않는다(종료는 SIGTERM·SIGINT). */
export type ServeHooks = { stop?: AbortSignal; onListening?(url: string): void }

const COMMAND = 'reference-app'
const SOURCES = [coreDbSource]
const USAGE = [
  `사용법: ${COMMAND} [명령]`,
  '  serve           서버를 시작한다(기본)',
  '  migrate         마이그레이션을 적용한다',
  '  migrate status  DB 모드와 적용·남은 마이그레이션을 보여 준다',
  '  config check    설정을 검증하고 최종 값을 보여 준다(시크릿 가림)',
]

class UsageError extends Error {}

type Command = 'serve' | 'migrate' | 'migrate status' | 'config check'

function parseCommand(argv: string[]): Command {
  let positionals: string[]
  try {
    ;({ positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {} }))
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e))
  }
  const joined = positionals.join(' ')
  if (joined === '') return 'serve'
  if (joined === 'serve' || joined === 'migrate' || joined === 'migrate status' || joined === 'config check') return joined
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
    if (command === 'config check') return await configCheck(env, io)
    const config = readConfig(env, (m) => io.err(`경고: ${m}`))
    if (command === 'migrate') return await migrate(config, io)
    if (command === 'migrate status') return await migrateStatus(config, io)
    return await serve(config, hooks)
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

async function configCheck(env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const result = checkConfig({ core: coreFragments, service: serviceConfig, env })
  const { text, exitCode } = formatConfigCheck(result, schema)
  for (const line of lines(text)) (exitCode === 0 ? io.out : io.err)(line)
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

/** SIGTERM·SIGINT(또는 hooks.stop)를 받으면 서버 → DB 풀 순서로 닫고 0을 돌려준다. 텔레메트리는 진입점이 마지막에 닫는다. */
async function serve(config: AppConfig, hooks: ServeHooks): Promise<number> {
  const logger = createLogger({ level: config.LOG_LEVEL, format: config.LOG_FORMAT, name: COMMAND })
  const handle = createDb(config, { onError: (err) => logger.warn(`database connection lost: ${err.message}`) })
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
    app = await buildServer({ config, pool: handle.pool, logger })
    url = await app.listen({ host: config.HOST, port: config.PORT })
  } catch (e) {
    stopped.dispose()
    try {
      await app?.close()
    } finally {
      await handle.close()
    }
    throw e
  }

  hooks.onListening?.(url)
  const reason = await stopped.promise
  logger.info({ reason }, '종료 신호를 받아 서버를 닫습니다')
  try {
    await app.close()
  } finally {
    await handle.close()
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
  })
  await telemetry.shutdown()
  process.exitCode = code
}
