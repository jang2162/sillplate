import { Writable } from 'node:stream'
import { startPostgres } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { safeError } from '../src/error.ts'
import { createLogger } from '../src/index.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let client: pg.Client
beforeAll(async () => {
  server = await startPostgres()
  client = new pg.Client({ connectionString: server.url })
  await client.connect()
  await client.query('CREATE TABLE person (email text CONSTRAINT person_email_key UNIQUE, age int CHECK (age > 0))')
  await client.query("INSERT INTO person VALUES ('taken@secret.example', 1)")
}, 180_000)
afterAll(async () => {
  await client?.end()
  await server?.stop()
})

async function failure(text: string, params: unknown[] = []): Promise<Error & Record<string, unknown>> {
  return client.query(text, params).then(
    () => {
      throw new Error('expected a failure')
    },
    (e) => e,
  )
}

/** drizzle-orm의 `DrizzleQueryError`와 같은 모양. */
function drizzleError(query: string, params: unknown[], cause: Error): Error {
  return Object.assign(new Error(`Failed query: ${query}\nparams: ${params.join(',')}`, { cause }), { query, params })
}

function logged(write: (log: ReturnType<typeof createLogger>) => void, errorValues?: 'omit' | 'keep') {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk))
      done()
    },
  })
  write(createLogger({ level: 'info', format: 'json', name: 'test', errorValues }, stream))
  return { text: lines.join(''), json: JSON.parse(lines[0]!) }
}

const INSERT = 'INSERT INTO person (email) VALUES ($1)'
const SECRET = 'taken@secret.example'

describe('safeError with real PostgreSQL errors', () => {
  it('drops the row from a unique violation and keeps what identifies it', async () => {
    const err = await failure(INSERT, [SECRET])
    expect(err.detail).toContain(SECRET)
    const safe = safeError(err)
    expect(JSON.stringify(safe)).not.toContain(SECRET)
    expect(safe).toMatchObject({ code: '23505', constraint: 'person_email_key', table: 'person', schema: 'public' })
    expect(safe.message).toBeUndefined()
    expect(safe.stack).toMatch(/^\s+at /)
    expect(err.detail).toContain(SECRET) // 받은 오류는 그대로다
  })

  it.each([
    ['a check violation', 'INSERT INTO person VALUES ($1, -7731)', ['x'], '7731'],
    ['a bad value', 'SELECT $1::int', ['VALUE-7731'], 'VALUE-7731'],
  ])('drops the value from %s', async (_name, sql, params, value) => {
    const err = await failure(sql, params)
    expect(`${err.message} ${String(err.detail)}`).toContain(value)
    expect(JSON.stringify(safeError(err))).not.toContain(value)
  })

  it('keeps the message of errors that carry no values', async () => {
    expect(safeError(await failure('SELECT * FROM missing_table'))).toMatchObject({
      code: '42P01',
      message: 'relation "missing_table" does not exist',
    })
  })
})

describe('safeError with wrapped errors', () => {
  it('drops the parameters of a Drizzle-shaped error and keeps the SQL', async () => {
    const err = drizzleError(INSERT, [SECRET], await failure(INSERT, [SECRET]))
    const safe = safeError(new Error(`could not save: ${err.message}`, { cause: err }))
    expect(JSON.stringify(safe)).not.toContain(SECRET)
    expect(safe).toMatchObject({ message: 'could not save: …', cause: { query: INSERT, cause: { code: '23505' } } })
  })

  it('hides literals in SQL, JSON fragments and thrown values', () => {
    expect(safeError(drizzleError(`ALTER ROLE a PASSWORD 'it''s ${SECRET}'`, [], new Error('x'))).query).toBe("ALTER ROLE a PASSWORD '…'")
    let parse: unknown
    try {
      JSON.parse(SECRET)
    } catch (e) {
      parse = e
    }
    expect(JSON.stringify(safeError(new Error((parse as Error).message, { cause: parse })))).not.toContain('taken')
    expect(safeError(SECRET)).toEqual({ type: 'string' })
  })

  it('ends on circular causes and keeps inner errors of an AggregateError', () => {
    const loop = new Error('loop')
    loop.cause = loop
    expect(safeError(loop).cause?.message).toBe('loop')
    const both = new AggregateError([Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })], 'all failed')
    expect(safeError(both)).toMatchObject({ type: 'AggregateError', errors: [{ code: 'ECONNREFUSED', message: 'refused' }] })
  })
})

describe('createLogger errorValues', () => {
  it.each(['err', 'error', 'cause'])('omits values under %s by default', async (key) => {
    const err = await failure(INSERT, [SECRET])
    const { text, json } = logged((log) => log.error({ [key]: err }, 'failed'))
    expect(text).not.toContain(SECRET)
    expect(json[key]).toMatchObject({ type: err.constructor.name, code: '23505' })
    expect(json.msg).toBe('failed')
  })

  it('does not leak through msg, format arguments or child loggers', async () => {
    const err = await failure('SELECT $1::int', ['VALUE-7731'])
    const writes: ((log: ReturnType<typeof createLogger>) => void)[] = [
      (log) => log.error(err),
      (log) => log.error({ err }),
      (log) => log.error('failed: %s', err),
      (log) => log.child({ a: 1 }).error(err),
    ]
    for (const write of writes) {
      const { text, json } = logged(write)
      expect(text).not.toContain('7731')
      expect(json.msg).toBeTruthy()
    }
    expect(logged((log) => log.error(new Error('plain'))).json).toMatchObject({ msg: 'plain', err: { message: 'plain' } })
    expect(logged((log) => log.info({ error: 'text', msg: 'own' })).json).toMatchObject({ error: 'text', msg: 'own' })
  })

  it('keep leaves the pino output as it was', async () => {
    const err = await failure(INSERT, [SECRET])
    expect(logged((log) => log.error(err), 'keep').json).toMatchObject({
      err: { detail: err.detail, message: err.message },
      msg: err.message,
    })
  })
})
