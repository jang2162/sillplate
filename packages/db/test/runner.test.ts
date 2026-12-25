import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestDatabase, createTestPool, startPostgres } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertMigrationsApplied, ensureDbMode, MigrationError, MigrationPendingError, runMigrations } from '../src/index.ts'
import type { MigrationSource } from '../src/index.ts'

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

let server: Awaited<ReturnType<typeof startPostgres>>
let pool: pg.Pool
const tempDirs: string[] = []

async function tempDir(files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sillplate-mig-'))
  tempDirs.push(dir)
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body)
  return dir
}

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)

afterAll(async () => {
  await server?.stop()
})

beforeEach(async () => {
  pool = createTestPool({ connectionString: await createTestDatabase(server.url), max: 5 })
})

afterEach(async () => {
  await pool.end()
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const rows = async (sql: string) => (await pool.query(sql)).rows
const pkgA = (): MigrationSource => ({ name: 'pkg-a', dir: fixture('pkg-a'), major: 0 })

describe('runMigrations', () => {
  it('applies files in order and records checksums', async () => {
    const { applied } = await runMigrations({ pool, sources: [pkgA()] })
    expect(applied).toEqual(['pkg-a 0001_a.sql', 'pkg-a 0002_b.sql'])
    const recorded = await rows('SELECT package, version, name, checksum FROM core.schema_migrations ORDER BY version')
    expect(recorded).toHaveLength(2)
    expect(recorded[0]).toMatchObject({ package: 'pkg-a', version: 1, name: '0001_a.sql' })
    expect(recorded[0].checksum).toMatch(/^[0-9a-f]{64}$/)
  })

  it('second run applies nothing', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const { applied } = await runMigrations({ pool, sources: [pkgA()] })
    expect(applied).toEqual([])
  })

  it('rejects changed checksum', async () => {
    const dir = await tempDir()
    await cp(fixture('pkg-a'), dir, { recursive: true })
    const source: MigrationSource = { name: 'pkg-a', dir, major: 0 }
    await runMigrations({ pool, sources: [source] })
    await writeFile(join(dir, '0002_b.sql'), 'CREATE TABLE core.pkg_a_two (id int PRIMARY KEY, extra int);')
    const err = await runMigrations({ pool, sources: [source] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MigrationError)
    expect((err as Error).message).toBe('이미 적용된 마이그레이션이 바뀌었습니다: pkg-a 0002_b.sql')
  })

  it('rejects an applied file that disappeared', async () => {
    const dir = await tempDir()
    await cp(fixture('pkg-a'), dir, { recursive: true })
    const source: MigrationSource = { name: 'pkg-a', dir, major: 0 }
    await runMigrations({ pool, sources: [source] })
    await rm(join(dir, '0002_b.sql'))
    await expect(runMigrations({ pool, sources: [source] })).rejects.toThrow('적용된 마이그레이션 파일이 없습니다: pkg-a 0002_b.sql')
  })

  it('rejects file names that do not match NNNN_name.sql', async () => {
    const dir = await tempDir({ 'init.sql': 'SELECT 1;' })
    await expect(runMigrations({ pool, sources: [{ name: 'bad', dir, major: 0 }] })).rejects.toBeInstanceOf(MigrationError)
  })

  it('failed file rolls back and stops', async () => {
    const dir = await tempDir({
      '0001_ok.sql': 'CREATE TABLE core.ok_t (id int);',
      '0002_bad.sql': 'CREATE TABLE core.half_t (id int);\nSELECT * FROM does_not_exist;',
      '0003_never.sql': 'CREATE TABLE core.never_t (id int);',
    })
    const source: MigrationSource = { name: 'fail', dir, major: 0 }
    const err = await runMigrations({ pool, sources: [source] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MigrationError)
    expect((err as Error).message).toContain('0002_bad.sql')
    const recorded = await rows('SELECT name FROM core.schema_migrations')
    expect(recorded.map((r) => r.name)).toEqual(['0001_ok.sql'])
    const tables = await rows(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'core' AND table_name LIKE '%\\_t' ORDER BY 1",
    )
    expect(tables.map((r) => r.table_name)).toEqual(['ok_t'])
  })

  it('runs core files as app_owner in roles mode and resets the role after a failure', async () => {
    const dir = await tempDir({
      '0001_ok.sql': 'CREATE TABLE core.owned_t (id int);',
      '0002_bad.sql': 'SELECT * FROM does_not_exist;',
    })
    // 연결 하나뿐인 풀이라 실패 뒤 같은 연결의 역할을 확인할 수 있다.
    const single = createTestPool({ connectionString: pool.options.connectionString, max: 1 })
    try {
      await expect(runMigrations({ pool: single, sources: [{ name: 'own', dir, major: 0 }] })).rejects.toThrow(MigrationError)
      const who = await single.query('SELECT current_user AS u, session_user AS s')
      expect(who.rows[0].u).toBe(who.rows[0].s)
    } finally {
      await single.end()
    }
    expect(await rows("SELECT tableowner FROM pg_tables WHERE schemaname = 'core' AND tablename = 'owned_t'")).toEqual([
      { tableowner: 'app_owner' },
    ])

    let serviceUser = ''
    await runMigrations({
      pool,
      sources: [],
      service: {
        name: 'svc',
        pending: async () => 0,
        migrate: async ({ pool: p }) => {
          serviceUser = (await p.query('SELECT current_user AS u')).rows[0].u
        },
      },
    })
    expect(serviceUser).not.toBe('app_owner')
  })

  it('ensureDbMode before the first run still lets core files record as app_owner', async () => {
    expect(await ensureDbMode(pool)).toBe('roles')
    const { applied } = await runMigrations({ pool, sources: [pkgA()] })
    expect(applied).toEqual(['pkg-a 0001_a.sql', 'pkg-a 0002_b.sql'])
  })

  it('gives app_owner CREATE on core without grant option', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const acl = await rows(`SELECT privilege_type, is_grantable FROM (
      SELECT (aclexplode(nspacl)).* FROM pg_namespace WHERE nspname = 'core'
    ) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = 'app_owner' ORDER BY 1`)
    expect(acl).toEqual([
      { privilege_type: 'CREATE', is_grantable: false },
      { privilege_type: 'USAGE', is_grantable: true },
    ])
  })

  it('no-transaction header runs outside transaction', async () => {
    const dir = await tempDir({
      '0001_t.sql': 'CREATE TABLE core.idx_t (id int);',
      '0002_idx.sql': '-- sillplate:no-transaction\nCREATE INDEX CONCURRENTLY idx_t_id ON core.idx_t (id);',
    })
    const { applied } = await runMigrations({ pool, sources: [{ name: 'idx', dir, major: 0 }] })
    expect(applied).toEqual(['idx 0001_t.sql', 'idx 0002_idx.sql'])
    expect(await rows("SELECT indexname FROM pg_indexes WHERE indexname = 'idx_t_id'")).toHaveLength(1)
    expect(await rows("SELECT 1 FROM core.schema_migrations WHERE package = 'idx'")).toHaveLength(2)
  })

  it('refuses to skip a major', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const err = await runMigrations({ pool, sources: [{ ...pkgA(), major: 2 }] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MigrationError)
    expect((err as Error).message).toBe('pkg-a: 메이저 버전을 건너뛸 수 없습니다(0.x → 2.x). 먼저 1.x 마지막 버전으로 올리세요.')
  })

  it('adopts baseline on next major', async () => {
    // major 0을 version 2까지 적용한 DB. 0001이 만든 pkg_a_one 테이블이 이미 있다.
    await runMigrations({ pool, sources: [pkgA()] })
    const dir = await tempDir({
      '0001_a.sql': 'CREATE TABLE core.pkg_a_one (id int PRIMARY KEY);', // 실행되면 "이미 존재" 오류
      '0002_c.sql': 'CREATE TABLE core.pkg_a_three (id int PRIMARY KEY);',
    })
    const next: MigrationSource = { name: 'pkg-a', dir, major: 1, baseline: 1, requires: { major: 0, version: 2 } }
    const { applied } = await runMigrations({ pool, sources: [next] })
    expect(applied).toEqual(['pkg-a 0002_c.sql'])
    const recorded = await rows('SELECT major, version FROM core.schema_migrations WHERE major = 1 ORDER BY version')
    expect(recorded).toEqual([
      { major: 1, version: 1 },
      { major: 1, version: 2 },
    ])
    expect(await rows("SELECT 1 FROM pg_tables WHERE tablename = 'pkg_a_three'")).toHaveLength(1)
  })

  it('concurrent runners apply once', async () => {
    const sources = [pkgA(), { name: 'pkg-b', dir: fixture('pkg-b'), major: 0 }]
    const results = await Promise.all([runMigrations({ pool, sources }), runMigrations({ pool, sources })])
    expect(results.flatMap((r) => r.applied)).toHaveLength(4)
    expect(await rows('SELECT 1 FROM core.schema_migrations')).toHaveLength(4)
  })

  it('service migrator runs after core', async () => {
    let sawCore = false
    await runMigrations({
      pool,
      sources: [pkgA()],
      service: {
        name: 'svc',
        pending: async () => 0,
        migrate: async ({ pool: p }) => {
          const r = await p.query("SELECT count(*)::int AS n FROM core.schema_migrations WHERE package = 'pkg-a'")
          sawCore = r.rows[0].n === 2
        },
      },
    })
    expect(sawCore).toBe(true)
  })

  it('assertMigrationsApplied names the command', async () => {
    const err = await assertMigrationsApplied({ pool, sources: [pkgA()], command: 'reference-app migrate' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MigrationPendingError)
    expect((err as Error).message).toBe('미적용 마이그레이션 2건이 있어 시작하지 않습니다. 먼저 실행하세요: reference-app migrate')
    await runMigrations({ pool, sources: [pkgA()] })
    await expect(assertMigrationsApplied({ pool, sources: [pkgA()], command: 'x' })).resolves.toBeUndefined()
  })

  it('rejects a service migrator when the pool has a single connection', async () => {
    const small = createTestPool({ connectionString: pool.options.connectionString, max: 1 })
    try {
      const err = await runMigrations({
        pool: small,
        sources: [pkgA()],
        service: { name: 'svc', pending: async () => 0, migrate: async () => undefined },
      }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(MigrationError)
      expect((err as Error).message).toBe('서비스 마이그레이션을 함께 실행하려면 DATABASE_POOL_MAX가 2 이상이어야 합니다.')
    } finally {
      await small.end()
    }
  })

  it('rejects a baseline larger than the file count', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const next: MigrationSource = { ...pkgA(), major: 1, baseline: 3, requires: { major: 0, version: 2 } }
    await expect(runMigrations({ pool, sources: [next] })).rejects.toThrow(MigrationError)
  })

  it('rejects the next major without requires', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    await expect(runMigrations({ pool, sources: [{ ...pkgA(), major: 1 }] })).rejects.toThrow('requires')
  })

  it('rejects requires.major that differs from the DB major', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const next: MigrationSource = { ...pkgA(), major: 1, requires: { major: 5, version: 1 } }
    await expect(runMigrations({ pool, sources: [next] })).rejects.toThrow('requires.major(5)')
  })

  it('rejects the next major when the DB is below requires.version', async () => {
    await runMigrations({ pool, sources: [pkgA()] })
    const next: MigrationSource = { ...pkgA(), major: 1, requires: { major: 0, version: 3 } }
    await expect(runMigrations({ pool, sources: [next] })).rejects.toThrow('현재 2번')
  })

  it('rejects a source whose major is lower than the DB', async () => {
    const dir = await tempDir({ '0001_a.sql': 'SELECT 1;' })
    await runMigrations({ pool, sources: [{ name: 'down', dir, major: 1 }] })
    const err = await runMigrations({ pool, sources: [{ name: 'down', dir, major: 0 }] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MigrationError)
    expect((err as Error).message).toContain('더 새로운')
  })

  it('logs lock waiting and the empty run', async () => {
    const lines: string[] = []
    await runMigrations({ pool, sources: [pkgA()] })
    await runMigrations({ pool, sources: [pkgA()], log: (l) => lines.push(l) })
    expect(lines).toContain('적용할 마이그레이션이 없습니다.')
    const holder = await pool.connect()
    try {
      await holder.query('SELECT pg_advisory_lock(7020251208)')
      const waiting: string[] = []
      const run = runMigrations({ pool, sources: [pkgA()], log: (l) => waiting.push(l) })
      await vi.waitFor(() => expect(waiting).toContain('마이그레이션 잠금을 기다리는 중…'))
      await holder.query('SELECT pg_advisory_unlock(7020251208)')
      await run
    } finally {
      holder.release()
    }
  })
})
