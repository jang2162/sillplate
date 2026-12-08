export const RESERVED_PATHS: readonly string[] = [
  '/api/v1/orgs',
  '/api/v1/me',
  '/api/v1/admin',
  '/api/auth',
  '/api/config',
  '/scim/v2',
  '/health',
  '/ready',
  '/.well-known',
]

/** 호출자는 정규화된 라우트 패턴(쿼리 문자열 없음)을 넘긴다. 대소문자를 구분한다. */
export function isReservedPath(path: string): boolean {
  return RESERVED_PATHS.some((r) => path === r || path.startsWith(`${r}/`))
}

/** corePaths는 core가 직접 등록한 경로라 예약 경로여도 허용한다. */
export function assertNoReservedConflict(paths: string[], corePaths: string[]): void {
  const core = new Set(corePaths)
  for (const path of paths) {
    if (!core.has(path) && isReservedPath(path)) throw new Error(`예약 경로와 겹칩니다: ${path}`)
  }
}
