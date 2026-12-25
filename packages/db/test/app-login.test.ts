import { randomBytes } from 'node:crypto'
import { startPostgres } from '@sillplate/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { grantAppLogin } from '../src/index.ts'
import { asAdmin, rolesDatabase, singleDatabase } from './helpers.ts'
import type { Migrated } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let h: Migrated
beforeAll(async () => {
  server = await startPostgres()
  h = await rolesDatabase(server.url)
  await h.pool.query(`
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    CREATE SCHEMA records;
    CREATE TABLE records.migration (id int);
    CREATE TABLE public.users (id serial PRIMARY KEY, name text);
    CREATE TABLE public."userAccount" (id int);
    CREATE TABLE public.members (org_id uuid NOT NULL, user_id int);
    CREATE TABLE public.note (org_id uuid NOT NULL);
    SELECT core.enable_tenant_rls('public.note');
  `)
}, 180_000)
afterAll(async () => {
  await h?.close()
  await server?.stop()
})

const newLogin = () => ({ login: `App ${randomBytes(4).toString('hex')}`, password: `p'"\\${randomBytes(4).toString('hex')}` })

function urlFor(login: string, password: string): string {
  const url = new URL(h.url)
  url.username = encodeURIComponent(login)
  url.password = encodeURIComponent(password)
  return url.toString()
}

const grants = [
  { tables: ['records.migration'], privileges: ['SELECT' as const] },
  { tables: ['public.users', 'public."userAccount"'], privileges: ['SELECT' as const, 'INSERT' as const] },
]

it('creates a login, grants only what was listed, and can run twice', async () => {
  const { login, password } = newLogin()
  await grantAppLogin({ pool: h.pool, login, password, grants })
  await grantAppLogin({ pool: h.pool, login, password, grants })

  await asAdmin(urlFor(login, password), async (app) => {
    await app.query('SELECT FROM records.migration')
    await app.query("INSERT INTO public.users (name) VALUES ('a')")
    await app.query('SELECT mode FROM core.db_mode')
    await expect(app.query('DELETE FROM public.users')).rejects.toThrow('permission denied')
    await expect(app.query('SELECT FROM public.note')).rejects.toThrow('permission denied')
    await app.query('BEGIN')
    await app.query('SET LOCAL ROLE app_user')
    await app.query('SELECT FROM public.note')
    await app.query('ROLLBACK')
  })
})

it('changes the password only when one is given', async () => {
  const { login, password } = newLogin()
  await expect(grantAppLogin({ pool: h.pool, login })).rejects.toThrow('이(가) 없습니다')
  await grantAppLogin({ pool: h.pool, login, password })
  await grantAppLogin({ pool: h.pool, login })
  await grantAppLogin({ pool: h.pool, login, password: '' })
  await asAdmin(urlFor(login, password), (app) => app.query('SELECT 1'))
  await grantAppLogin({ pool: h.pool, login, password: 'changed' })
  await expect(asAdmin(urlFor(login, password), (app) => app.query('SELECT 1'))).rejects.toThrow('password authentication failed')
  await asAdmin(urlFor(login, 'changed'), (app) => app.query('SELECT 1'))
})

it('rejects a login that bypasses RLS and rolls the password back', async () => {
  const { login, password } = newLogin()
  await asAdmin(server.url, (admin) => admin.query(`CREATE ROLE "${login}" LOGIN BYPASSRLS PASSWORD 'old'`))
  await expect(grantAppLogin({ pool: h.pool, login, password })).rejects.toThrow('우회')
  await asAdmin(urlFor(login, 'old'), (app) => app.query('SELECT 1'))
})

it('rejects org tables unless the caller says they are read before the org is known', async () => {
  const { login, password } = newLogin()
  const members = { tables: ['public.members'], privileges: ['SELECT' as const] }
  await expect(grantAppLogin({ pool: h.pool, login, password, grants: [members] })).rejects.toThrow('beforeOrg')
  await expect(grantAppLogin({ pool: h.pool, login })).rejects.toThrow('이(가) 없습니다') // 앞의 실패가 로그인을 남기지 않았다
  await grantAppLogin({ pool: h.pool, login, password, grants: [{ ...members, beforeOrg: true }] })
  await asAdmin(urlFor(login, password), (app) => app.query('SELECT FROM public.members'))
})

it('rejects mistakes and single mode', async () => {
  const { login, password } = newLogin()
  const call = (tables: string[], privileges: string[]) =>
    grantAppLogin({ pool: h.pool, login, password, grants: [{ tables, privileges: privileges as 'SELECT'[] }] })
  await expect(call(['public.nope'], ['SELECT'])).rejects.toThrow('public.nope')
  await expect(call(['public.users'], ['ALL'])).rejects.toThrow('ALL')
  await expect(call(['public.users'], [])).rejects.toThrow(TypeError)
  const single = await singleDatabase(server.url)
  await expect(grantAppLogin({ pool: single.pool, login: new URL(single.url).username })).rejects.toThrow('roles')
  await single.close()
})
