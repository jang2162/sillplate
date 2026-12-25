import type pg from 'pg'

export type TestRoute = { method: string; path: string }

// 이 패키지는 Fastify와 Hono에 의존하지 않는다. 필요한 모양만 받는다.
type FastifyLike = { addHook(name: 'onRoute', hook: (route: { method: string | string[]; url: string }) => void): unknown }
type HonoLike = { routes: readonly TestRoute[] }

/** Fastify 앱에 등록되는 라우트를 모은다. **라우트를 등록하기 전에** 부른다. 돌려준 배열이 등록하는 대로 찬다. */
export function recordRoutes(app: FastifyLike): TestRoute[] {
  const routes: TestRoute[] = []
  app.addHook('onRoute', ({ method, url }) => {
    for (const m of [method].flat()) routes.push({ method: m, path: url })
  })
  return routes
}

/** Hono 앱의 라우트. 라우트를 다 붙인 뒤 부른다. 미들웨어(`use`)는 뺀다. `app.all`은 미들웨어와 구별할 수 없어 함께 빠진다. */
export function routesOf(app: HonoLike): TestRoute[] {
  return app.routes.filter((r) => r.method !== 'ALL').map(({ method, path }) => ({ method, path }))
}

export type OrgRouteCheck = {
  /** `recordRoutes`·`routesOf`가 모은 것. `/api/v1/orgs/:orgSlug/` 아래만 본다. */
  routes: readonly TestRoute[]
  /** 앱을 부른다. `signedIn`이면 `orgSlug` 조직의 멤버로, 아니면 아무 인증 없이. `body`는 JSON을 푼 값이다. */
  request: (req: { method: string; path: string; signedIn: boolean }) => Promise<{ status: number; body: unknown }>
  /** 경로 매개변수에 넣을 값. 없는 것은 UUID로 채운다. 와일드카드는 `'*'`(이름이 있으면 그 이름)이고 기본은 `x`다. */
  fill?: Record<string, string>
  /** 로그인 없이 여는 라우트. 등록한 그대로 `'GET /api/v1/orgs/:orgSlug/files'`처럼 적는다. */
  public?: readonly string[]
  /** 로그인한 사람이 볼 수 있는 조직. 기본 `default`. */
  orgSlug?: string
}

const ORG_PATH = /^\/api\/v1\/orgs\/[:{*]/
const ANY_ID = '019a0000-0000-7000-8000-000000000000'
const OTHER_SLUG = 'sillplate-other-org'

/** `open`에서 시작하는 괄호 묶음의 끝 다음 자리. Hono의 `:id{[0-9]{3}}`, Fastify의 `:id(^\\d+$)`를 건너뛴다. */
function skipGroup(path: string, open: number): number {
  const pairs: Record<string, string> = { '{': '}', '(': ')' }
  const left = path[open] ?? ''
  const right = pairs[left]
  if (!right) return open
  let depth = 0
  for (let i = open; i < path.length; i++) {
    if (path[i] === left) depth++
    else if (path[i] === right && --depth === 0) return i + 1
  }
  return path.length
}

function fillPath(path: string, slug: string, fill: Record<string, string>): string {
  const [, rest = ''] = path.split('/api/v1/orgs/')
  let out = `/api/v1/orgs/${slug}`
  // 첫 매개변수가 조직의 자리다. 이름은 앱마다 달라도 된다.
  let first = true
  for (let i = 0; i < rest.length;) {
    const name = /^[:*](\w*)/.exec(rest.slice(i))
    if (!name) {
      out += rest[i++]
      continue
    }
    if (!first) out += rest[i] === '*' ? (fill[name[1] || '*'] ?? fill['*'] ?? 'x') : (fill[name[1] ?? ''] ?? ANY_ID)
    first = false
    i = skipGroup(rest, i + name[0].length)
    if (rest[i] === '?') i++
  }
  return out
}

function withoutRequestId(body: unknown): string {
  if (typeof body !== 'object' || body === null) return JSON.stringify(body) ?? ''
  return JSON.stringify({ ...body, requestId: undefined })
}

/**
 * 조직 확인을 빠뜨린 라우트를 찾는다. 모두 맞으면 빈 배열, 아니면 라우트와 까닭을 담은 글이다.
 * 라우트마다 로그인하지 않고 두 조직으로 불러 401, 로그인하고 볼 수 없는 조직으로 불러 404 `not_found`인지 본다.
 * 404의 본문이 라우트마다 다르면 그것도 낸다. 조직이 있는지 없는지를 알려 주는 셈이다.
 *
 * 로그인한 채 자기 조직으로는 부르지 않는다. 확인을 빠뜨린 쓰기 라우트는 실제로 실행되므로 버리는 DB에서 돌린다.
 */
export async function findUnguardedOrgRoutes(check: OrgRouteCheck): Promise<string[]> {
  const { request, fill = {}, orgSlug = 'default' } = check
  const names = check.routes
    .filter((r) => ORG_PATH.test(r.path) && r.method !== 'HEAD' && r.method !== 'OPTIONS')
    .map((r) => `${r.method} ${r.path}`)
  const routes = [...new Set(names)]
  // 모으지 못했는데 통과하는 일을 막는다.
  if (routes.length === 0) throw new Error('조직 라우트를 하나도 찾지 못했습니다. 라우트를 모으는 시점을 확인하세요.')
  const open = new Set(check.public)
  const stale = [...open].filter((name) => !routes.includes(name))
  if (stale.length > 0) throw new Error(`public에 적은 라우트가 없습니다: ${stale.join(', ')}`)

  const found: string[] = []
  const missing = new Map<string, string[]>()
  for (const route of routes) {
    const [method = '', path = ''] = route.split(' ')
    const call = (slug: string, signedIn: boolean) => request({ method, path: fillPath(path, slug, fill), signedIn })

    for (const slug of [orgSlug, OTHER_SLUG]) {
      if (open.has(route) && slug === orgSlug) continue
      const { status } = await call(slug, false)
      const allowed = open.has(route) ? [401, 404] : [401]
      if (!allowed.includes(status))
        found.push(`${route}: 로그인 없이 ${slug} 조직을 부르면 ${allowed.join('이나 ')}이어야 하는데 ${status}`)
    }

    const { status, body } = await call(OTHER_SLUG, true)
    const code = (body as { code?: unknown } | null | undefined)?.code
    if (status !== 404 || code !== 'not_found') {
      found.push(`${route}: 볼 수 없는 조직을 부르면 404 not_found여야 하는데 ${status} ${typeof code === 'string' ? code : '(code 없음)'}`)
      continue
    }
    const text = withoutRequestId(body)
    missing.set(text, [...(missing.get(text) ?? []), route])
  }
  const [, ...odd] = [...missing.values()].sort((a, b) => b.length - a.length)
  for (const route of odd.flat()) found.push(`${route}: 볼 수 없는 조직의 404 본문이 다른 라우트와 다름`)
  return found
}

export type TableCheck = {
  /** `org_id`가 없어도 되는 테이블(로그인, 마이그레이션 기록 등). `public` 밖의 것은 `drizzle.records`처럼 스키마를 붙인다. */
  withoutOrg?: readonly string[]
  /** `org_id`가 있지만 일부러 RLS를 걸지 않는 테이블(조직을 정하기 전에 읽는 멤버 목록 등). */
  exempt?: readonly string[]
}

type TableRow = { name: string; org: boolean; rls: boolean; forced: boolean; policy: boolean }

/**
 * 조직 격리가 빠진 테이블을 찾는다. 모두 맞으면 빈 배열이다. 마이그레이션을 모두 적용한 DB에서 부른다.
 * `org_id`가 있는데 RLS, `FORCE`, 정책 `tenant_isolation` 가운데 하나라도 없는 테이블과, `org_id`도 없고 목록에도 없는 테이블을 낸다.
 * 뒤의 것이 있어야 `org_id`를 빠뜨린 새 테이블을 찾는다. 스키마 `core`는 보지 않는다.
 */
export async function findUnprotectedTables(db: Pick<pg.Pool, 'query'>, check: TableCheck = {}): Promise<string[]> {
  const { withoutOrg = [], exempt = [] } = check
  const { rows } = await db.query<TableRow>(`
    SELECT CASE n.nspname WHEN 'public' THEN c.relname::text ELSE n.nspname || '.' || c.relname END AS name,
      EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped) AS org,
      c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
      EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policy
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('core', 'information_schema') AND n.nspname !~ '^pg_'
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY 1`)
  const found: string[] = []
  for (const { name, org, rls, forced, policy } of rows) {
    if (exempt.includes(name)) continue
    if (!org) {
      if (!withoutOrg.includes(name)) found.push(`${name}: org_id가 없습니다`)
      continue
    }
    const lacks = [!rls && 'RLS', !forced && 'FORCE', !policy && 'tenant_isolation 정책'].filter(Boolean)
    if (lacks.length > 0) found.push(`${name}: ${lacks.join(', ')} 없음`)
  }
  const names = new Set(rows.map((r) => r.name))
  // 이름이 바뀐 테이블이 목록에 남으면 다음에 같은 이름으로 만든 테이블이 검사를 피한다.
  for (const name of [...withoutOrg, ...exempt]) if (!names.has(name)) found.push(`${name}: 목록에 있지만 테이블이 없습니다`)
  return found
}
