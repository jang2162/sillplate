import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import type pg from 'pg'

/** 다른 프로세스가 이 폴더를 쓰고 있다. */
export class DirectoryLockedError extends Error {
  override name = 'DirectoryLockedError'
}

/** 파일 시스템이 잠금을 받지 않는다(일부 네트워크 드라이브). 잠금 없이 뜰지는 앱이 정한다. */
export class LockUnsupportedError extends Error {
  override name = 'LockUnsupportedError'
}

/** 같은 DB와 `key`를 쓰는 서버가 이미 돌고 있다. */
export class ServerLockedError extends Error {
  override name = 'ServerLockedError'
}

const POLL_MS = 100

// SQLite 결과 코드의 아래 8비트. https://www.sqlite.org/rescode.html
const SQLITE_BUSY = 5
const NO_LOCKING = new Set([3 /* PERM */, 10 /* IOERR */, 15 /* PROTOCOL */, 22 /* NOLFS */])

/** `node:sqlite`가 낸 오류를 가른다. 권한이나 경로의 문제는 받은 그대로 돌려준다. */
export function classifySqliteError(err: unknown, dir: string): 'busy' | Error {
  const code = ((err as { errcode?: number }).errcode ?? 0) & 0xff
  if (code === SQLITE_BUSY) return 'busy'
  if (NO_LOCKING.has(code)) return new LockUnsupportedError(`이 파일 시스템에서는 잠금을 쓸 수 없습니다: ${dir}`, { cause: err })
  return err instanceof Error ? err : new Error(String(err))
}

// 부른 쪽이 해제 함수를 버려도 잠금이 가비지 수집으로 풀리지 않게 붙들어 둔다.
const heldDirectories = new Set<DatabaseSync>()

/**
 * 폴더 하나를 한 프로세스만 쓰게 한다(ADR-0010 「조직 폴더는 한 프로세스만 쓴다」). 폴더가 없으면 만든다. 돌려준 함수로 푼다.
 *
 * SQLite의 파일 잠금을 빌린다. 운영체제의 잠금이라 프로세스가 죽으면 풀리고 남은 잠금 파일을 치울 일이 없다.
 * 잠금 파일의 이름이 다르면 두 서버가 서로를 모른다. 이미 잠금을 쓰던 앱은 그 이름을 `file`로 준다.
 *
 * @throws DirectoryLockedError `waitMs`(기본 5초) 안에 못 잡았을 때
 * @throws LockUnsupportedError 파일 시스템이 잠금을 받지 않을 때
 */
export async function lockDirectory(dir: string, opts: { waitMs?: number; file?: string } = {}): Promise<() => void> {
  const { waitMs = 5_000, file = '.lock' } = opts
  await mkdir(dir, { recursive: true })
  const deadline = Date.now() + waitMs
  for (;;) {
    // SQLite의 기다리기(timeout)는 이벤트 루프를 멈추므로 쓰지 않는다.
    const db = new DatabaseSync(join(dir, file), { timeout: 0 })
    try {
      db.exec('BEGIN EXCLUSIVE')
    } catch (e) {
      db.close()
      const reason = classifySqliteError(e, dir)
      if (reason !== 'busy') throw reason
      if (Date.now() >= deadline) throw new DirectoryLockedError(`다른 프로세스가 이 폴더를 쓰고 있습니다: ${dir}`)
      await sleep(Math.min(POLL_MS, Math.max(1, deadline - Date.now())))
      continue
    }
    heldDirectories.add(db)
    return () => {
      if (heldDirectories.delete(db)) db.close()
    }
  }
}

export type ServerLockOptions = {
  /** 앱마다 다른 고정 값. 숫자는 그대로, 글자는 `hashtextextended(key, 0)`으로 쓴다. 바꾸면 옛 버전의 서버와 함께 돌 수 있다. */
  key: string | number | bigint
  /** 앞 서버가 끝나기를 기다리는 시간. 기본 60초. */
  waitMs?: number
  /** 다른 서버가 쥐고 있어 기다리기 시작했다. 많아야 한 번 부른다. 바로 잡거나 기다리지 않고 실패하면(`waitMs: 0`) 부르지 않는다. */
  onWaiting?: () => void
  /** 잠금을 쥔 연결을 잃었다. 다시 잡을 때까지 `held`가 거짓이다. */
  onLost?: (err: Error) => void
  /** 잃은 잠금을 다시 잡았다. */
  onRegained?: () => void
  /** 잃은 사이에 다른 서버가 잡았다. 잃을 때마다 많아야 한 번 부르고, 다시 잡기는 계속 시도한다. 보통 이 서버를 끝낸다. */
  onTaken?: () => void
}

export type ServerLock = {
  /** 지금 잠금을 쥐고 있는가. 거짓인 동안 새 작업을 꺼내지 않는다. */
  readonly held: boolean
  /** 풀을 닫기 전에 부른다. */
  release(): Promise<void>
}

const RETRY_MS = 500
const CHECK_MS = 5_000
/** 살아 있는지 묻는 질의의 상한. 서버가 멈추면 답도 오류도 오지 않는다. */
const ANSWER_MS = 5_000

function withinAnswerTime<T>(run: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('DB가 응답하지 않습니다.')), ANSWER_MS)
    timer.unref()
  })
  run.catch(() => undefined) // 늦게 온 실패가 처리되지 않은 오류가 되지 않게 한다.
  return Promise.race([run, late]).finally(() => clearTimeout(timer))
}

/**
 * DB 하나에 서버를 하나만 돌게 하는 advisory lock. 풀의 연결 하나를 늘 쥐고, 프로세스가 죽으면 풀린다.
 * 그 연결이 끊기면(DB 재시작) 다시 잡는다. 여러 대로 늘리는 방법이 아니다.
 *
 * 세션 잠금이라 트랜잭션 단위로 연결을 나눠 쓰는 커넥션 풀러(PgBouncer의 transaction 모드) 뒤에서는 쓸 수 없다.
 *
 * @throws ServerLockedError `waitMs` 안에 못 잡았을 때
 */
export async function acquireServerLock(pool: pg.Pool, opts: ServerLockOptions): Promise<ServerLock> {
  const { key, waitMs = 60_000 } = opts
  // pg.Pool은 max가 없으면 10을 쓴다.
  if ((pool.options.max ?? 10) < 2) throw new TypeError('서버 잠금이 연결 하나를 늘 쥐므로 풀의 크기가 2 이상이어야 합니다.')
  const [expression, param] = typeof key === 'string' ? ['hashtextextended($1, 0)', key] : ['$1::bigint', String(key)]

  let client: pg.PoolClient | undefined
  /** 잠금을 쥐었던 연결의 서버 쪽 번호. */
  let pid = 0
  let released = false
  let timer: NodeJS.Timeout | undefined
  let working: Promise<void> = Promise.resolve()
  let taken = false

  const tryLock = async (): Promise<boolean> => {
    const next = await pool.connect()
    try {
      const { rows } = await withinAnswerTime(
        next.query<{ ok: boolean; pid: number }>(`SELECT pg_try_advisory_lock(${expression}) AS ok, pg_backend_pid() AS pid`, [param]),
      )
      if (!rows[0]?.ok || released) {
        // 기다리는 사이에 release가 불렸으면 잡은 잠금이 남지 않게 연결을 닫는다.
        next.release(released)
        return false
      }
      pid = rows[0].pid
    } catch (e) {
      next.release(true)
      throw e
    }
    client = next
    next.on('error', (err) => lose(next, err))
    return true
  }

  function lose(lost: pg.PoolClient, err: Error): void {
    if (client !== lost) return
    client = undefined
    lost.release(true)
    if (released) return
    taken = false
    opts.onLost?.(err)
    schedule(0)
  }

  /** 쥐고 있으면 연결이 살아 있는지 묻고, 잃었으면 다시 잡아 본다. */
  async function check(): Promise<void> {
    const current = client
    if (current) {
      await withinAnswerTime(current.query('SELECT 1')).catch((e: Error) => lose(current, e))
      return
    }
    // 끊긴 연결을 DB가 아직 치우지 않았으면 그 연결이 잠금을 쥐고 있다. 다른 서버로 잘못 보지 않게 먼저 묻는다.
    const { rows } = await withinAnswerTime(pool.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid]))
    if (await tryLock()) {
      opts.onRegained?.()
    } else if (rows.length === 0 && !released && !taken) {
      taken = true
      opts.onTaken?.()
    }
  }

  function schedule(delay: number): void {
    clearTimeout(timer)
    timer = setTimeout(() => {
      working = check()
        .catch(() => undefined) // DB가 아직 돌아오지 않았다. 다음 차례에 다시 해 본다.
        .finally(() => {
          if (!released) schedule(client ? CHECK_MS : RETRY_MS)
        })
    }, delay)
    timer.unref()
  }

  const deadline = Date.now() + waitMs
  let waiting = false
  while (!(await tryLock())) {
    if (Date.now() >= deadline) throw new ServerLockedError('같은 DB를 쓰는 서버가 이미 실행 중입니다.')
    if (!waiting) opts.onWaiting?.()
    waiting = true
    await sleep(Math.min(RETRY_MS, Math.max(1, deadline - Date.now())))
  }
  schedule(CHECK_MS)

  return {
    get held() {
      return client !== undefined
    },
    async release() {
      if (released) return
      released = true
      clearTimeout(timer)
      // 풀이 가득 차 연결을 기다리는 중이면 끝나지 않을 수 있다. 늦게 잡은 연결은 tryLock이 닫는다.
      await withinAnswerTime(working).catch(() => undefined)
      const current = client
      client = undefined
      if (!current) return
      // 돌아온 뒤 다음 서버가 바로 잡을 수 있게 먼저 푼다. 답이 없어도 연결을 닫으면 풀린다.
      await withinAnswerTime(current.query(`SELECT pg_advisory_unlock(${expression})`, [param])).catch(() => undefined)
      current.release(true)
    },
  }
}
