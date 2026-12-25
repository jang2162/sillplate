import { CORE_PATHS } from './adapter-shared.ts'

/** 이 접두어 아래 전체가 core 것이다. 조직 경로(`/api/v1/orgs`)는 `ORG_RESOURCES_PREFIX`와 `RESERVED_ORG_RESOURCES`가 따로 정한다. */
export const RESERVED_PATHS: readonly string[] = [
  '/api/v1/me',
  '/api/v1/admin',
  '/api/auth',
  '/api/config',
  '/scim/v2',
  '/health',
  '/ready',
  '/.well-known',
]

/** 조직 목록·생성(`/api/v1/orgs`)과 조직 하나(`/api/v1/orgs/{orgSlug}`)는 core 것이고, 그 아래는 이름별로 나뉜다. */
export const ORG_RESOURCES_PREFIX = '/api/v1/orgs'

/**
 * `/api/v1/orgs/{orgSlug}/` 아래에서 core가 쓰는 리소스 이름. 여기 없는 이름은 서비스가 쓴다(ADR-0006 「경로」).
 *
 * 이름을 더하면 그 이름을 쓰던 서비스 라우트가 시작할 때 거부된다. 그래서 아직 계획만 있는 것까지 미리 넣는다.
 * 하위 기능(청구서·플랜은 `billing/`, SCIM 그룹은 `scim/`, 내보내기는 `data/`처럼)은 위 이름 아래에 두고 새 이름을 만들지 않는다.
 */
export const RESERVED_ORG_RESOURCES: readonly string[] = [
  // 멤버·초대·역할: ADR-0002 「권한 이름 규칙」의 member·invitation, 「기본 역할」, 「커스텀 역할」. ADR-0006 「경로」 예시 members.
  'members',
  'invitations',
  'roles',
  // 현재 사용자의 이 조직 안 역할·권한 집합. UI가 서버 응답으로 권한을 판단한다(ADR-0002 「커스텀 역할」).
  'permissions',
  'me',
  // 조직 정책(2FA·패스키 강제, 세션 만료, 강제 로그아웃, IP 허용 목록): ADR-0002 「권한 이름 규칙」의 security-policy, saas-guidelines 「인증·조직 관리 기본 기능」.
  'security-policy',
  'sessions',
  // SSO·SCIM·도메인 검증: ADR-0002 「권한 이름 규칙」의 sso·scim·domain, ADR-0007 「인증 수단의 구분」.
  'sso',
  'scim',
  'domains',
  // API 토큰·서비스 계정: ADR-0002 「API 토큰과 서비스 계정」, ADR-0006 「경로」 예시 api-keys, saas-guidelines 「공개」 표의 api-tokens 패키지.
  'api-keys',
  'api-tokens',
  'service-accounts',
  // 고객 웹훅: ADR-0003 「고객 웹훅」.
  'webhooks',
  // 감사 로그 조회·내보내기·SIEM 전송: ADR-0003 「조회·내보내기·전송」, ADR-0006 「경로」 예시 audit-events.
  'audit-events',
  'audit-log',
  // 결제·플랜 한도·사용량: ADR-0006 「경로」, saas-guidelines 「`saas` headless 라이브러리」·「Entitlements」, 「공개」 표의 usage 패키지.
  'billing',
  'entitlements',
  'usage',
  // 데이터 내보내기·가져오기: ADR-0002 「권한 이름 규칙」의 data, saas-guidelines 「공개」 표의 data-portability 패키지.
  'data',
  // 소유권 이전(이전 요청은 `ownership/` 아래), 삭제한 조직 복구: ADR-0002 「소유자」·「라이프사이클」.
  'ownership',
  'restore',
  // 여러 관리자가 함께 고치는 조직 설정: ADR-0006 「동시 수정 방지」.
  'settings',
]

const orgResources = new Set(RESERVED_ORG_RESOURCES)

// 파라미터(`:`), 와일드카드(`*`), 정규식 제약(Hono `{…}`, Fastify `(…)`)이 시작하는 자리.
const DYNAMIC = /[:*{}()]/

/** 리소스 이름 자리의 세그먼트가 core 이름과 맞을 수 있는가. 동적 부분 앞의 고정 글자로 시작하는 core 이름이 없으면 맞을 수 없다(`notes-:id`). */
function mayMatchOrgResource(segment: string): boolean {
  const dynamicAt = segment.search(DYNAMIC)
  if (dynamicAt === -1) return orgResources.has(segment)
  const literal = segment.slice(0, dynamicAt)
  return RESERVED_ORG_RESOURCES.some((r) => r.startsWith(literal))
}

/**
 * {orgSlug} 자리가 여러 세그먼트를 삼켜 core 이름 아래까지 닿을 수 있는가. 와일드카드(Hono는 경로 중간에 `*`를 허용한다)와
 * 정규식 제약이 그렇다. Hono의 정규식은 `/`와도 맞는다 — `:s{.+}/export`는 `/`를 쓰지 않고도 `/api/v1/orgs/acme/data/export`를 받는다.
 * 어떤 정규식이 `/`와 맞는지는 글자로 가려낼 수 없으므로 정규식 제약은 모양과 상관없이 예약으로 본다. 서비스는 slug 형식을 핸들러에서 검증한다.
 */
function mayMatchSeveralSegments(slug: string): boolean {
  return /[*{}()]/.test(slug)
}

/**
 * 호출자는 라우트 패턴(쿼리 문자열 없음)을 넘긴다. 비교 전에 소문자로 바꾸고 연속한 `/`를 하나로 합친다 — Fastify의 `caseSensitive: false`와
 * `ignoreDuplicateSlashes: true`에서는 `/api/v1/orgs/:s/Members`, `/api/v1//orgs/:s/members`가 `/api/v1/orgs/acme/members` 요청을 받는다.
 *
 * 조직 경로의 `{orgSlug}` 자리는 고정 slug든 파라미터든 가리지 않는다(와일드카드·정규식 제약이면 예약으로 본다). 리소스 이름 자리가 파라미터·와일드카드라
 * core 이름과도 맞을 수 있으면 예약으로 본다(`/api/v1/orgs/:orgSlug/*`, `/api/v1/orgs/:orgSlug/:resource`도 거부된다).
 * 서비스 이름 뒤의 와일드카드(`/api/v1/orgs/:orgSlug/notes/*`)는 허용한다. 와일드카드가 `/api/v1/orgs`보다 위에 있는 패턴(`/api/*`, `*`)은
 * 예약으로 보지 않는다 — Hono의 앱 전체 미들웨어가 그런 모양이다.
 */
export function isReservedPath(pattern: string): boolean {
  const path = normalize(pattern)
  if (RESERVED_PATHS.some((r) => path === r || path.startsWith(`${r}/`))) return true
  if (path === ORG_RESOURCES_PREFIX) return true
  if (!path.startsWith(`${ORG_RESOURCES_PREFIX}/`)) return false
  // rest[0]은 {orgSlug} 자리, rest[1]은 리소스 이름 자리다. 이름이 없거나 비면(`/api/v1/orgs/acme/`) 조직 하나 자체다.
  const rest = path.slice(ORG_RESOURCES_PREFIX.length + 1).split('/')
  const [slug = '', name] = rest
  if (name === undefined || name === '') return true
  if (mayMatchSeveralSegments(slug)) return true
  return mayMatchOrgResource(name)
}

const normalize = (pattern: string) => pattern.toLowerCase().replace(/\/{2,}/g, '/')

/**
 * 예약 경로 검사에서 뺄 라우트를 고르는 함수를 만든다. 항목은 라우트 패턴 그대로이거나, 그 아래 전체를 뜻하는 `<경로>/*`다.
 * 잘못 적은 항목은 조용히 아무것도 안 하거나 검사를 통째로 끄므로 만들 때 던진다.
 */
export function reservedExceptions(allowReserved: readonly string[] = []): (path: string) => boolean {
  const entries = allowReserved.map((raw) => {
    const entry = normalize(raw)
    const subtree = entry.endsWith('/*')
    const base = subtree ? entry.slice(0, -2) : entry
    if (!isReservedPath(entry)) throw new Error(`예약 경로가 아니라 예외로 둘 필요가 없습니다: ${raw}`)
    if (CORE_PATHS.some((p) => base === p || base.startsWith(`${p}/`))) {
      throw new Error(`core가 답하는 경로는 예외로 둘 수 없습니다: ${raw}`)
    }
    if (subtree && base.startsWith(ORG_RESOURCES_PREFIX)) {
      throw new Error(`조직 경로는 전체를 예외로 둘 수 없습니다. 라우트마다 적으세요: ${raw}`)
    }
    return { base, subtree }
  })
  return (path) => {
    const target = normalize(path)
    return entries.some(({ base, subtree }) => target === base || (subtree && target.startsWith(`${base}/`)))
  }
}

/** corePaths는 core가 직접 등록한 경로라 예약 경로여도 허용한다. */
export function assertNoReservedConflict(paths: string[], corePaths: string[]): void {
  const core = new Set(corePaths)
  for (const path of paths) {
    if (!core.has(path) && isReservedPath(path)) throw new Error(`예약 경로와 겹칩니다: ${path}`)
  }
}
