# sillplate 0단계(기반) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 빈 기준 앱이 로컬 Docker Compose로 실행되고 `/health`, `/ready`, `/api/config`가 응답한다(가이드 15.3 0단계 완료 기준).

**Architecture:** pnpm workspaces + Turborepo 모노레포. 공개 패키지 `@sillplate/config`(설정·암호화), `@sillplate/db`(Kysely·마이그레이션·RLS), `@sillplate/http`(프레임워크 중립 핸들러 + Fastify·Hono 어댑터), `@sillplate/telemetry`(pino·OpenTelemetry), 테스트 도우미 `@sillplate/testing`. 기준 앱 `examples/reference-app`(Fastify)이 이 패키지들을 붙여 `serve`·`migrate`·`config check` 명령을 내고, Compose로 앱 + Postgres를 띄운다.

**Tech Stack:** Node 24, TypeScript(strict, ESM), Zod 4, pg + Kysely, Fastify, Hono, pino, OpenTelemetry SDK, Vitest, Testcontainers, oxlint + oxfmt, lefthook, changesets, Docker buildx.

**Spec:** `docs/ops/stage0-handoff.md`, `docs/adr/0001-tech-stack.md`, `docs/adr/0002-tenant-and-permission-model.md`(2.5), `docs/adr/0004-configuration.md`, `docs/adr/0005-db-migrations.md`, `docs/adr/0006-api-and-errors.md`. 이 계획이 새로 정한 것은 Task 1이 ADR-0008로 기록한다.

## Global Constraints

- 런타임: `mise.toml`에 `node = "24.21.0"`, `"npm:pnpm" = "10.0.0"`. `package.json`의 `engines.node`는 `">=24"`, `packageManager`는 `"pnpm@10.0.0"`.
- 도구 판은 형제 프로젝트(mintage-stamp)와 같게 **정확히 고정**: `typescript 7.0.2`, `vitest 5.1.2`, `oxfmt 0.81.0`, `oxlint 1.96.0`, `lefthook 2.2.4`, `guideline-manage 0.30.0`, `@intellectronica/ruler 0.3.44`, `@types/node 24.19.4`. 나머지 devDependencies도 정확한 판(`^` 없음). 공개 패키지의 runtime `dependencies`는 `^` 범위.
- 라이브러리 API를 쓰기 전에 현재 문서를 확인한다(context7). 이 계획의 API 이름은 결정이지 문서 대체가 아니다.
- 고정 이름: PostgreSQL 스키마 `core`, 기록 테이블 `core.schema_migrations`, 함수 `core.enable_tenant_rls()`. 바꾸지 않는다.
- 앱·패키지 코드는 `process.env`를 직접 읽지 않는다(ADR-0004 7장). 예외는 `packages/config/src/load.ts`의 기본 인자와 CLI 진입점 한 곳. oxlint 규칙으로 막는다.
- 환경 변수 이름: core 공통은 접두어 없이 기능 영역 이름, 기준 앱 고유는 `REFAPP_`(ADR-0004 3장).
- 사람이 읽는 설정·마이그레이션 오류는 한국어, API 오류 `title`·`detail`은 영어(ADR-0006 5장).
- 커밋은 `git commit -s`(DCO `Signed-off-by`), 파일은 경로로 stage한다(`git add -A` 금지). 커밋 메시지는 영어.
- Postgres는 16 이상. 테스트 컨테이너 이미지는 `postgres:16-alpine`, Compose는 `postgres:16`.
- 소스 조건: 각 패키지 `exports`에 `"@sillplate/source": "./src/index.ts"` 조건을 두고 `tsconfig.base.json`의 `customConditions`와 Vitest `resolve.conditions`에 넣어, 테스트·타입 검사가 빌드 없이 소스를 본다. 배포용은 `default: "./dist/index.js"`, `types: "./dist/index.d.ts"`.

## Review Focus

- `_FILE`이 가리키는 파일 끝의 줄바꿈(Docker secrets는 보통 `\n`으로 끝난다) → 값에 들어가지 않아야 한다. Task 4 테스트 `file variant trims trailing newline`.
- 시크릿 변수 값이 검증 오류 메시지·경고·`config check` 출력에 그대로 찍힘 → 어느 출력에도 원문이 없어야 한다. Task 4 테스트 `secret values never appear in errors`.
- 컨테이너 두 개가 `MIGRATE_ON_START=true`로 동시에 시작 → 한쪽만 적용하고 다른 쪽은 기다렸다가 "적용할 것 없음"으로 끝나야 한다. Task 7 테스트 `concurrent runners apply once`.
- 악성 `X-Request-Id`(200자, 줄바꿈 포함) → 그대로 반사하지 않고 새로 만든 ID를 써야 한다. Task 10 테스트 `rejects malformed request id`.
- DB가 응답하지 않을 때 `/ready` → 요청이 매달리지 않고 2초 안에 503 `unavailable`이어야 한다. Task 10 테스트 `ready times out to 503`.

---

### Task 1: 모노레포 골격과 개발 도구

**Files:**
- Create: `mise.toml`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `tsconfig.json`, `vitest.config.ts`, `.oxfmtrc.json`, `.oxlintrc.json`, `lefthook.yml`, `orca.yaml`, `LICENSE`, `.changeset/config.json`, `.changeset/README.md`, `renovate.json`, `CONTRIBUTING.md`, `docs/adr/0008-stage0-implementation.md`
- Create: `packages/config/package.json`, `packages/config/tsconfig.json`, `packages/config/src/index.ts`(빈 export), `packages/config/test/smoke.test.ts`
- Modify: `.gitignore`(블록 바깥에 `node_modules/`, `dist/`, `*.tsbuildinfo`, `.turbo/`, `.env`, `.env.local`)

**Interfaces:**
- Produces: 루트 스크립트 `build`(turbo), `typecheck`(`tsc -b`), `test`(`vitest run`), `lint`(`oxlint --type-aware`), `fmt`, `fmt:check`, `gen`(turbo, Task 5·12가 채움), `prepare`(`if git rev-parse --git-dir >/dev/null 2>&1; then lefthook install && guideline apply; fi`). 패키지 틀(`package.json`·`tsconfig.json`)은 이후 Task가 그대로 복제한다.

- [ ] **Step 1:** `mise.toml`, 루트 `package.json`, `pnpm-workspace.yaml`(`packages/*`, `examples/*`, `tests/*`)을 Global Constraints 판으로 쓴다. 추가 devDependencies: `turbo`, `@changesets/cli`, `oxlint-tsgolint`.
- [ ] **Step 2:** `tsconfig.base.json`: `strict`, `module: nodenext`, `target: es2024`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `rewriteRelativeImportExtensions`, `declaration`, `customConditions: ["@sillplate/source"]`. 패키지 `tsconfig.json`은 `composite`, `outDir: dist`, `rootDir: src`. 루트 `tsconfig.json`은 references만.
- [ ] **Step 3:** `.oxfmtrc.json`은 mintage-stamp와 같은 값(`printWidth 140`, `semi false`, `singleQuote`, `trailingComma all`, 같은 `ignorePatterns`). `.oxlintrc.json`에 node 플러그인의 `no-process-env`를 `error`로 켜고, `packages/config/src/load.ts`·`examples/*/src/cli.ts`만 override로 끈다. 규칙 이름은 oxlint 문서로 확인한다.
- [ ] **Step 4:** `lefthook.yml`은 mintage-stamp 파일을 그대로 가져온다(pre-commit fmt 두 판 + lint, pre-push fmt-check·lint·typecheck·test, post-checkout·post-merge·post-rewrite). `orca.yaml`도 mintage-stamp 것을 쓰되 `pnpm install --frozen-lockfile` 뒤에 그대로 codegraph init.
- [ ] **Step 5:** `LICENSE`(MIT, `Copyright (c) 2026 jang2162`), `CONTRIBUTING.md`(DCO: 모든 커밋에 `git commit -s`, PR은 DCO 봇이 검사), `.changeset/config.json`(`access: public`, `baseBranch: main`, `ignore: ["reference-app", "@sillplate/compat-tests"]`), `renovate.json`(`config:recommended`, `rangeStrategy: pin` for devDependencies, `oxlint`·`oxfmt`·`oxlint-tsgolint`를 `oxc` 그룹으로, `postgres` 이미지 메이저 16 유지).
- [ ] **Step 6:** `docs/adr/0008-stage0-implementation.md`에 이 계획이 정한 것을 결정으로 기록한다: 패키지 구성(`http`, `telemetry`, `testing`), 설정 메타데이터 방식(Task 3), 암호문 형식(Task 6), 마이그레이션 파일·메이저 규칙(Task 7), DB 모드(Task 8), 요청 ID 규칙(Task 10). 상태 `결정됨`, 날짜 2026-12-08. `.ruler/50-project.md`의 ADR 범위를 `0001~0008`로 고치고 `pnpm exec guideline apply`.
- [ ] **Step 7:** `packages/config/test/smoke.test.ts`에 `expect(await import('@sillplate/config')).toBeTypeOf('object')` 하나를 쓰고 `mise trust && mise install && pnpm install`.
- [ ] **Step 8:** 확인. `pnpm typecheck && pnpm lint && pnpm fmt:check && pnpm test` 모두 0, 테스트 **1개 실행**을 출력에서 확인. `git status`에 `pnpm-lock.yaml`만 있고 다른 lockfile이 없다.
- [ ] **Step 9:** 커밋 `chore: scaffold monorepo and tooling`.

### Task 2: CI 워크플로와 DCO 봇 설정

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/dco.yml`

**Interfaces:**
- Consumes: Task 1 루트 스크립트.
- Produces: CI 잡 이름 `lint`, `typecheck`, `test`, `gen-check`, `image`, `smoke`. Task 13이 `gen-check`·`image`·`smoke`의 내용을 채운다(여기서는 잡만 두고 `if: hashFiles('examples/reference-app/Dockerfile') != ''`로 건너뛰게 한다).
- DCO 검사는 가이드 1장·14장 2번 결정대로 **DCO 봇**(GitHub App `dco`)이 한다. 저장소에는 봇 설정 파일만 두고, 앱 설치는 사람이 한다(「이 계획 밖」).

- [ ] **Step 1:** `.github/dco.yml`에 `require: members: true`(저장소 멤버 커밋도 서명 필수)를 쓴다. 키 이름은 DCO 앱 문서로 확인한다.
- [ ] **Step 2:** `ci.yml`: `jdx/mise-action`으로 런타임 → `pnpm install --frozen-lockfile` → 잡별 `pnpm lint`·`pnpm fmt:check`(lint 잡 안), `pnpm typecheck`, `pnpm test`(ubuntu 러너의 Docker로 Testcontainers 사용). 액션은 커밋 SHA로 고정한다.
- [ ] **Step 3:** `actionlint`가 있으면 돌리고(없으면 `pnpm dlx` 말고 건너뜀을 보고), 커밋 `ci: add CI workflow and DCO bot config`.

### Task 3: 설정 스키마 메타데이터와 core 조각

**Files:**
- Create: `packages/config/src/meta.ts`, `packages/config/src/fragments.ts`, `packages/config/test/meta.test.ts`
- Modify: `packages/config/src/index.ts`

**Interfaces:**
- Produces:
  - `type EnvMeta = { description: string; secret?: boolean; public?: string; example?: string; aliases?: string[] }` — `public`은 `/api/config`에 내보낼 camelCase 키, `aliases`는 옛 이름.
  - `env<T extends z.ZodType>(schema: T, meta: EnvMeta): T` — `configRegistry`(=`z.registry<EnvMeta>()`)에 등록. `.default()`·`.optional()`을 다 붙인 **마지막에** 감싼다(`register`는 같은 인스턴스를 돌려준다).
  - `getEnvMeta(schema: z.ZodType): EnvMeta | undefined`
  - `type ConfigFragment = z.ZodObject<Record<string, z.ZodType>>`
  - `coreBase: ConfigFragment` — `DEPLOYMENT_MODE`(`selfhost`|`cloud`, 기본 `selfhost`, public `deploymentMode`), `PUBLIC_URL`(필수 URL, 끝 `/` 제거, public `publicUrl`, example `https://app.example.com`), `HOST`(기본 `0.0.0.0`), `PORT`(정수 1~65535, 기본 3000), `TRUST_PROXY`(선택 문자열), `LOG_LEVEL`(`fatal|error|warn|info|debug|trace`, 기본 `info`), `LOG_FORMAT`(`json|pretty`, 기본 `json`), `TELEMETRY_DISABLED`(`true|false` 문자열 → boolean, 기본 false).
  - `encryptionConfig: ConfigFragment` — `SECRET_ENCRYPTION_KEYS`(필수, secret, example `k1:<base64 32바이트>`).
  - `booleanEnv(defaultValue: boolean)` — `"true"`/`"false"`만 받는 스키마.

- [ ] **Step 1:** 실패 테스트.
  ```ts
  test('env attaches metadata to the outermost schema', () => {
    const s = env(z.string().default('x'), { description: 'd', secret: true })
    expect(getEnvMeta(s)).toEqual({ description: 'd', secret: true })
  })
  test('coreBase parses defaults', () => {
    const v = coreBase.parse({ PUBLIC_URL: 'https://a.example.com/' })
    expect(v).toMatchObject({ DEPLOYMENT_MODE: 'selfhost', PUBLIC_URL: 'https://a.example.com', HOST: '0.0.0.0', PORT: 3000, LOG_LEVEL: 'info', LOG_FORMAT: 'json', TELEMETRY_DISABLED: false })
  })
  test('booleanEnv rejects yes', () => expect(booleanEnv(false).safeParse('yes').success).toBe(false))
  test('every coreBase field has a description', () => {
    for (const [k, s] of Object.entries(coreBase.shape)) expect(getEnvMeta(s)?.description, k).toBeTruthy()
  })
  ```
- [ ] **Step 2:** `pnpm vitest run packages/config/test/meta.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3:** 구현. 모든 필드의 `description`은 한국어 한 줄(`.env.example`·문서에 그대로 나간다).
- [ ] **Step 4:** 같은 명령 → PASS 4개.
- [ ] **Step 5:** 커밋 `feat(config): add env metadata and core fragments`.

### Task 4: `loadConfig` — 합치기, `_FILE`, 별칭, 오타 경고, 가림

**Files:**
- Create: `packages/config/src/load.ts`, `packages/config/src/errors.ts`, `packages/config/src/redact.ts`, `packages/config/src/suggest.ts`, `packages/config/test/load.test.ts`

**Interfaces:**
- Consumes: Task 3 `env`, `getEnvMeta`, `ConfigFragment`.
- Produces:
  - `type LoadOptions<S extends ConfigFragment> = { core: ConfigFragment[]; service?: S; env?: Record<string, string | undefined>; readFile?: (path: string) => string; onWarning?: (message: string) => void }` — `env` 기본 `process.env`, `readFile` 기본 `fs.readFileSync(p, 'utf8')`, `onWarning` 기본 stderr 한 줄.
  - `checkConfig(opts): { ok: true; values: Values; warnings: string[] } | { ok: false; issues: ConfigIssue[]; warnings: string[] }`
  - `loadConfig(opts): Values` — 실패면 `ConfigError`를 던진다.
  - `type ConfigIssue = { key: string; message: string }`
  - `class ConfigError extends Error { issues: ConfigIssue[] }` — `message`는 `설정 오류 N건:\n  - KEY: 메시지` 형식(ADR-0004 7장 예시 그대로).
  - `mergeFragments(core: ConfigFragment[], service?: ConfigFragment): ConfigFragment` — 같은 키가 두 조각에 있으면 `Error('설정 키 중복: KEY')`.
  - `redactValues(values: Record<string, unknown>, schema: ConfigFragment): Record<string, unknown>` — secret 필드는 `'****'`.
  - `suggestKey(unknown: string, known: string[]): string | undefined` — 편집 거리 2 이하 중 가장 가까운 것.
- 규칙(결정):
  - 시크릿 필드(`meta.secret`)마다 `KEY_FILE`을 받는다. 둘 다 있으면 이슈 `KEY: KEY와 KEY_FILE을 함께 줄 수 없습니다.` 파일 내용은 끝의 `\r?\n` 하나만 뗀다. 읽기 실패는 이슈 `KEY_FILE: 파일을 읽을 수 없습니다(<경로>).`
  - 별칭: `meta.aliases`의 옛 이름만 있으면 그 값을 쓰고 경고 `OLD은(는) NEW로 바뀌었습니다. 다음 메이저 버전에서 옛 이름은 받지 않습니다.` 둘 다 있으면 새 이름을 쓰고 경고 `OLD은(는) 무시됩니다. NEW가 우선합니다.`
  - 오타 경고: 병합 스키마 키들의 첫 `_` 앞 조각 + `_`(예: `DATABASE_`, `SMTP_`, `REFAPP_`)을 알려진 접두어로 삼는다. 그 접두어로 시작하는데 스키마 키·`_FILE` 변형·별칭 어디에도 없는 변수마다 경고 `X은(는) 알 수 없는 변수입니다.` + 제안이 있으면 ` Y을(를) 뜻하셨나요?`.
  - 필수 누락 메시지: `필수입니다.` + `meta.example`이 있으면 ` 예) KEY=<example>`. 시크릿 필드의 다른 검증 실패 메시지에는 받은 값을 넣지 않는다(Zod 기본 메시지가 값을 담으면 바꾼다).
  - 빈 문자열은 값이 없는 것으로 본다(Compose에서 `KEY=`가 흔하다).

- [ ] **Step 1:** 실패 테스트(한 파일, 이름 그대로).
  ```ts
  const svc = z.object({ REFAPP_GREETING: env(z.string().default('hi'), { description: 'g' }) })
  const base = { PUBLIC_URL: 'https://a.example.com', SECRET_ENCRYPTION_KEYS: 'k1:' + Buffer.alloc(32).toString('base64') }
  test('collects all issues at once', () => {
    const r = checkConfig({ core: [coreBase, encryptionConfig], env: {} })
    expect(r.ok).toBe(false)
    expect(r.issues.map((i) => i.key).sort()).toEqual(['PUBLIC_URL', 'SECRET_ENCRYPTION_KEYS'])
    expect(r.issues.find((i) => i.key === 'PUBLIC_URL')!.message).toBe('필수입니다. 예) PUBLIC_URL=https://app.example.com')
  })
  test('ConfigError message lists every issue', () => {
    expect(() => loadConfig({ core: [coreBase], env: {} })).toThrow(/^설정 오류 1건:\n  - PUBLIC_URL: 필수입니다/)
  })
  test('file variant trims trailing newline', () => {
    const v = loadConfig({ core: [coreBase, encryptionConfig], env: { PUBLIC_URL: base.PUBLIC_URL, SECRET_ENCRYPTION_KEYS_FILE: '/s' }, readFile: () => base.SECRET_ENCRYPTION_KEYS + '\n' })
    expect(v.SECRET_ENCRYPTION_KEYS).toBe(base.SECRET_ENCRYPTION_KEYS)
  })
  test('value and _FILE together is an error', () => { /* 두 개 다 주면 issues에 SECRET_ENCRYPTION_KEYS */ })
  test('alias is used with a warning', () => { /* service 필드 aliases: ['OLD_GREETING'], env OLD_GREETING=yo → 값 'yo', warnings[0] 정확한 문장 */ })
  test('typo warning suggests the known key', () => {
    const r = checkConfig({ core: [coreBase], service: svc, env: { PUBLIC_URL: base.PUBLIC_URL, REFAPP_GREETNG: 'x' } })
    expect(r.warnings).toContain('REFAPP_GREETNG은(는) 알 수 없는 변수입니다. REFAPP_GREETING을(를) 뜻하셨나요?')
  })
  test('secret values never appear in errors', () => {
    const r = checkConfig({ core: [encryptionConfig], env: { SECRET_ENCRYPTION_KEYS: 'not-valid-SUPERSECRET' } })
    expect(JSON.stringify(r)).not.toContain('SUPERSECRET')
  })
  test('duplicate keys across fragments throw', () => expect(() => mergeFragments([coreBase, coreBase])).toThrow('설정 키 중복: DEPLOYMENT_MODE'))
  test('redactValues masks secrets', () => { /* SECRET_ENCRYPTION_KEYS → '****', PORT 그대로 */ })
  test('empty string counts as missing', () => { /* PUBLIC_URL: '' → 필수입니다 */ })
  ```
  `encryptionConfig`의 형식 검증(Task 6의 `parseKeyring`)은 Task 6에서 붙인다. 여기서는 `SECRET_ENCRYPTION_KEYS`가 `id:base64` 목록 정규식만 검사하게 두면 마지막 테스트 둘이 의미를 갖는다.
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현. 검증은 병합 스키마의 `safeParse` 한 번으로 모든 이슈를 모으고, 이슈 경로의 첫 요소를 `key`로 쓴다.
- [ ] **Step 4:** 실행 → PASS 10개.
- [ ] **Step 5:** 커밋 `feat(config): load and validate config from env`.

### Task 5: 공개 설정, `.env.example`·설정 문서 생성, `config check` 출력

**Files:**
- Create: `packages/config/src/render.ts`, `packages/config/test/render.test.ts`

**Interfaces:**
- Consumes: Task 3·4.
- Produces:
  - `publicConfig(values: Record<string, unknown>, schema: ConfigFragment): Record<string, unknown>` — `meta.public`이 있는 필드만 그 키로.
  - `renderEnvExample(schema: ConfigFragment): string` — 필드마다 `# <description>` 줄, 필수면 `# (필수)`, 시크릿이면 `# (시크릿, KEY_FILE로도 줄 수 있음)`, 다음 줄 `KEY=<기본값 또는 example 또는 빈 값>`. 키 순서는 스키마 순서. 끝 줄바꿈 하나.
  - `renderConfigDocs(schema: ConfigFragment, title: string): string` — 마크다운 표 `| 변수 | 필수 | 기본값 | 시크릿 | 공개 | 설명 |`.
  - `formatConfigCheck(result: ReturnType<typeof checkConfig>, schema: ConfigFragment): { text: string; exitCode: 0 | 1 }` — 성공이면 `설정 정상` + 경고 + `KEY=값`(가림) 목록, 실패면 `ConfigError` 메시지 + 경고. 실패 시 1.

- [ ] **Step 1:** 실패 테스트: `publicConfig`가 `{ deploymentMode: 'selfhost', publicUrl: 'https://a.example.com' }`만 돌려준다(PORT 없음). `renderEnvExample(coreBase)`의 `PUBLIC_URL` 부분이 정확히 `# 외부에서 접속하는 주소...\n# (필수)\nPUBLIC_URL=https://app.example.com\n`(설명 문장은 Task 3에서 쓴 것). `formatConfigCheck`가 시크릿을 `****`로 찍고 실패 시 `exitCode 1`. 문서 표 머리글 정확히 일치.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS.
- [ ] **Step 5:** 커밋 `feat(config): render env example, docs and config check`.

### Task 6: DB 비밀값 암호화(`SECRET_ENCRYPTION_KEYS`)

**Files:**
- Create: `packages/config/src/crypto.ts`, `packages/config/test/crypto.test.ts`
- Modify: `packages/config/src/fragments.ts`(`SECRET_ENCRYPTION_KEYS`가 `parseKeyring`으로 검증)

**Interfaces:**
- Produces:
  - `parseKeyring(value: string): Keyring` — `id:base64` 쉼표 목록. id는 `[A-Za-z0-9_-]{1,32}`, 키는 base64 디코딩 길이 정확히 32바이트, id 중복 금지. 실패 메시지(한국어)에 키 원문을 넣지 않는다.
  - `type Keyring = { primaryId: string; keys: Map<string, Buffer> }`
  - `createSecretBox(keyring: Keyring): SecretBox`
  - `interface SecretBox { encrypt(plaintext: string, aad?: string): string; decrypt(token: string, aad?: string): string; needsRotation(token: string): boolean }`
- 암호문 형식(결정): `sb1:<keyId>:<base64url(iv 12바이트 ‖ ciphertext ‖ tag 16바이트)>`. AES-256-GCM, iv는 매번 `randomBytes(12)`. `aad`는 어느 컬럼의 값인지 묶는 문자열(예: `webhook_endpoint.secret`). 모르는 keyId, 형식 오류, 인증 실패는 모두 `SecretBoxError`(메시지에 원문·키 없음).
- 재암호화 명령은 암호화 값을 담는 테이블이 생기는 1단계 이후로 미룬다(ADR-0008에 적는다).

- [ ] **Step 1:** 실패 테스트: 왕복(`decrypt(encrypt('s')) === 's'`), 같은 평문 두 번 암호화하면 다른 토큰, 다른 `aad`로 복호화하면 `SecretBoxError`, 토큰 한 글자 바꾸면 `SecretBoxError`, 키 교체(`k2,k1` 링으로 `k1` 토큰 복호화 성공 + `needsRotation === true`, 새 토큰은 `sb1:k2:`로 시작), `parseKeyring('k1:short')`가 원문 `short`를 담지 않은 오류, 중복 id 오류.
- [ ] **Step 2:** FAIL 확인. **Step 3:** `node:crypto`로 구현. **Step 4:** PASS 확인.
- [ ] **Step 5:** 커밋 `feat(config): add AES-256-GCM secret box with key rotation`.

### Task 7: `@sillplate/testing`과 마이그레이션 실행기

**Files:**
- Create: `packages/testing/{package.json,tsconfig.json,src/index.ts,src/postgres.ts}`
- Create: `packages/db/{package.json,tsconfig.json}`, `packages/db/src/{index.ts,config.ts,client.ts,migrations/files.ts,migrations/runner.ts,migrations/status.ts}`, `packages/db/test/runner.test.ts`, `packages/db/test/fixtures/{pkg-a,pkg-b}/*.sql`

**Interfaces:**
- Produces (`@sillplate/testing`): `startPostgres(): Promise<{ url: string; stop(): Promise<void> }>` — `@testcontainers/postgresql`, `postgres:16-alpine`, 슈퍼유저 URL. `createTestDatabase(url): Promise<string>` — 같은 컨테이너에 임의 이름 DB를 만들고 그 URL. 테스트 파일마다 컨테이너 하나, 테스트마다 DB 하나.
- Produces (`@sillplate/db`):
  - `dbConfig: ConfigFragment` — `DATABASE_URL`(필수, secret — 비밀번호를 담는다), `DATABASE_POOL_MAX`(정수, 기본 10), `MIGRATE_ON_START`(`booleanEnv(false)`).
  - `createDb(cfg: { DATABASE_URL: string; DATABASE_POOL_MAX: number }): { pool: pg.Pool; db: Kysely<unknown>; close(): Promise<void> }`
  - `type MigrationSource = { name: string; dir: string; major: number; baseline?: number; requires?: { major: number; version: number } }` — `name`은 `core.schema_migrations.package` 값(예: `@sillplate/db`). 배열 순서가 실행 순서다.
  - `type ServiceMigrator = { name: string; migrate(ctx: { pool: pg.Pool }): Promise<void>; pending?(ctx: { pool: pg.Pool }): Promise<number> }`
  - `runMigrations(opts: { pool: pg.Pool; sources: MigrationSource[]; service?: ServiceMigrator; log?: (line: string) => void }): Promise<{ applied: string[] }>`
  - `getMigrationStatus(opts: { pool; sources; service? }): Promise<MigrationStatus>`; `type MigrationStatus = { applied: Entry[]; pending: Entry[]; servicePending: number | null }`; `Entry = { package: string; version: number; name: string }`.
  - `assertMigrationsApplied(opts & { command: string }): Promise<void>` — 남은 것이 있으면 `MigrationPendingError`, 메시지 `미적용 마이그레이션 N건이 있어 시작하지 않습니다. 먼저 실행하세요: <command>`.
  - `class MigrationError extends Error`(체크섬·메이저·파일 오류).
- 규칙(결정):
  - 파일 이름 `NNNN_<설명>.sql`(4자리, 패키지 안에서 1부터). 그 밖의 파일 이름은 `MigrationError`.
  - 첫 줄이 `-- sillplate:no-transaction`이면 트랜잭션 없이 실행하고, 그 밖은 파일 하나 = 트랜잭션 하나(기록 행 삽입 포함).
  - 체크섬: 파일 바이트의 sha256 hex. 적용된 파일의 체크섬이 다르면 `MigrationError('이미 적용된 마이그레이션이 바뀌었습니다: <package> <파일>')`. 같은 메이저에서 적용 기록은 있는데 파일이 없으면 `MigrationError('적용된 마이그레이션 파일이 없습니다: ...')`.
  - 기록 테이블(실행기가 먼저 만든다, 멱등): `CREATE SCHEMA IF NOT EXISTS core; CREATE TABLE IF NOT EXISTS core.schema_migrations (package text, major int, version int, name text, checksum text, applied_at timestamptz DEFAULT now(), PRIMARY KEY (package, major, version))`.
  - 메이저 규칙: DB에 기록된 그 패키지의 최대 `major`를 M이라 하자. 기록 없음 → 모든 파일 실행. `source.major === M` → 남은 파일 실행. `source.major === M + 1` → `requires`가 있어야 하고 DB의 M 메이저 최대 version이 `requires.version` 이상이어야 한다. 그러면 `version <= baseline` 파일은 실행하지 않고 기록만 남긴 뒤 나머지를 실행한다. `source.major > M + 1` → `MigrationError('<package>: 메이저 버전을 건너뛸 수 없습니다(M.x → N.x). 먼저 (M+1).x 마지막 버전으로 올리세요.')`. 지금은 모든 패키지가 0.x라 `major: 0`.
  - 동시 실행 방지: 전용 연결에서 `pg_advisory_lock(7020251208)`(세션 잠금), `finally`에서 `pg_advisory_unlock`. 상수는 ADR-0008에 적는다.
  - core 소스 전부 → `service.migrate()` 순서.

- [ ] **Step 1:** 실패 테스트(`runner.test.ts`, Testcontainers):
  - `applies files in order and records checksums` — fixtures `pkg-a`(`0001_a.sql`, `0002_b.sql`) 적용 후 `core.schema_migrations` 2행, `applied` 배열이 `['pkg-a 0001_a.sql', 'pkg-a 0002_b.sql']`.
  - `second run applies nothing`.
  - `rejects changed checksum` — 임시 디렉터리에 복사한 파일을 적용 후 수정 → `MigrationError` 메시지에 파일 이름.
  - `failed file rolls back and stops` — 두 번째 파일이 SQL 오류면 첫 파일 기록만 남고 두 번째의 부분 변경이 없다.
  - `no-transaction header runs outside transaction` — `CREATE INDEX CONCURRENTLY` 파일이 성공.
  - `refuses to skip a major` — DB 기록 major 0, source major 2 → 정확한 메시지.
  - `adopts baseline on next major` — major 0을 version 2까지 적용한 DB에 `{ major: 1, baseline: 1, requires: { major: 0, version: 2 } }` 소스 → `0001`은 실행되지 않고(테이블 재생성 오류가 없고) 기록만, `0002`는 실행.
  - `concurrent runners apply once` — 같은 DB에 `runMigrations` 두 개를 `Promise.all`로 → 기록 행 수가 파일 수와 같고 둘 다 성공.
  - `service migrator runs after core` — 서비스 migrate가 core 테이블 존재를 확인하는 SQL을 돌린다.
  - `assertMigrationsApplied names the command` — 남은 것이 있으면 메시지가 `먼저 실행하세요: reference-app migrate`로 끝난다.
- [ ] **Step 2:** `pnpm vitest run packages/db` → FAIL. **Step 3:** 구현. **Step 4:** PASS, 실행 개수 10 확인.
- [ ] **Step 5:** 커밋 `feat(db): add SQL migration runner with checksums, locking and major checks`.

### Task 8: DB 모드, `core.enable_tenant_rls()`, 테넌트 트랜잭션

**Files:**
- Create: `packages/db/migrations/0001_core_foundation.sql`, `packages/db/src/{mode.ts,tenant.ts,sources.ts}`, `packages/db/test/rls.test.ts`

**Interfaces:**
- Consumes: Task 7.
- Produces:
  - `coreDbSource: MigrationSource` — `{ name: '@sillplate/db', dir: <패키지의 migrations 절대 경로>, major: 0 }`. 이후 core 패키지 소스는 이 뒤에 온다.
  - `type DbMode = 'roles' | 'single'`
  - `ensureDbMode(pool): Promise<DbMode>` — `runMigrations`가 core 소스 적용 **전에** 부른다. `core.db_mode` 행이 있으면 그 값. 없으면 현재 사용자가 슈퍼유저이거나 세 역할을 만들 수 있으면 `roles`(NOLOGIN 역할 `app_owner`, `app_user`, `app_system BYPASSRLS`를 만들고 셋 다 `current_user`에 GRANT), 아니면 `single`. 결과를 `core.db_mode`(`mode text NOT NULL CHECK (mode IN ('roles','single'))`, 한 행)에 기록. 모드는 한 번 정하면 바꾸지 않는다.
  - `getDbMode(pool): Promise<DbMode | null>`
  - `withTenant<T>(db: Kysely<any>, orgId: string, fn: (trx: Transaction<any>) => Promise<T>, mode: DbMode): Promise<T>` — 트랜잭션 시작 → roles면 `SET LOCAL ROLE app_user` → `SELECT set_config('app.org_id', $1, true)` → fn.
  - `withSystem<T>(db, fn, mode): Promise<T>` — roles면 `SET LOCAL ROLE app_system`, single이면 `set_config('app.system', 'on', true)`. 패키지 밖에서 `app.system`을 직접 설정하지 않는다(ADR-0005 7.2, 린트 규칙은 1단계에서).
  - SQL `core.enable_tenant_rls(tbl regclass)`: `ENABLE` + `FORCE ROW LEVEL SECURITY`, 정책 `tenant_isolation` `USING/WITH CHECK (org_id = current_setting('app.org_id', true)::uuid)`. `core.db_mode`가 `single`이면 조건에 `OR current_setting('app.system', true) = 'on'`을 더한다. roles면 `GRANT SELECT, INSERT, UPDATE, DELETE ON <tbl> TO app_user, app_system`. 두 번 불러도 오류 없음(정책은 `DROP POLICY IF EXISTS` 후 생성).
  - 마이그레이션 실행 중 roles 모드면 `SET ROLE app_owner`로 객체를 만든다(소유자 = `app_owner`). `0001_core_foundation.sql`은 `core` 스키마 권한(`GRANT USAGE ON SCHEMA core TO app_user, app_system` — roles일 때만, `DO` 블록으로 분기)과 함수 정의를 담는다.

- [ ] **Step 1:** 실패 테스트(`rls.test.ts`, 슈퍼유저 DB → roles 모드):
  - `superuser database picks roles mode` — `getDbMode` = `'roles'`, `pg_roles`에 세 역할.
  - `tenant cannot read another tenant` — 서비스 테이블 `public.doc(id uuid, org_id uuid)` 생성 + `SELECT core.enable_tenant_rls('public.doc')`, org A·B 행을 `withSystem`으로 넣고, `withTenant(A)`의 `SELECT count(*)`가 1, `withTenant(A)`에서 B 행 `UPDATE`가 0행, B의 `org_id`로 `INSERT`가 RLS 오류.
  - `no org set sees nothing` — `withTenant` 없이 `SET LOCAL ROLE app_user` 후 조회 0행(fail closed).
  - `single mode` — `CREATEROLE` 없는 로그인 사용자(테스트가 만든다, DB 소유자)로 연결한 새 DB → `'single'`, 같은 격리 테스트 통과, `withSystem`이면 두 조직 모두 보임, 일반 트랜잭션에서는 0행.
  - `enable_tenant_rls is idempotent`.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS(5개).
- [ ] **Step 5:** 커밋 `feat(db): add db modes, tenant RLS helper and tenant transactions`.

### Task 9: 0단계 검증 — Better Auth `core` 스키마, drizzle-kit `public` 한정

**Files:**
- Create: `tests/compat/{package.json,tsconfig.json}`, `tests/compat/test/better-auth-core-schema.test.ts`, `tests/compat/test/drizzle-public-only.test.ts`, `tests/compat/drizzle/{schema.ts,drizzle.config.ts}`
- Modify: `docs/adr/0005-db-migrations.md`(4장 마지막 줄에 검증 결과와 날짜), 결과가 실패면 ADR-0005 2·4·10장을 `public` + `core_` 접두어로 고친다(인계 문서 3장)

**Interfaces:**
- Consumes: `startPostgres`, `createDb`, `runMigrations`, `coreDbSource`.
- `@sillplate/compat-tests`는 private, 배포하지 않는다. devDependencies: `better-auth`, `drizzle-orm`, `drizzle-kit`(정확한 판).

- [ ] **Step 1:** `better-auth core schema` 테스트: Better Auth CLI(`@better-auth/cli generate`)가 내는 Postgres DDL을 `core` 스키마로 옮긴 SQL을 픽스처로 두고 적용 → `betterAuth({ database: { db: kysely.withSchema('core'), type: 'postgres' }, emailAndPassword: { enabled: true } })`(설정 모양은 Better Auth 문서로 확인) → `auth.api.signUpEmail`로 가입 → `core."user"`에 1행, `public`에 Better Auth 테이블이 없다 → `auth.api.signInEmail` 성공 → `core.session`에 1행.
- [ ] **Step 2:** `drizzle-kit keeps core untouched` 테스트: core 마이그레이션을 적용한 DB에 `schemaFilter: ['public']`인 설정으로 `drizzle-kit push --force`(서브프로세스) → `public.document` 생성, `core.schema_migrations`·`core.db_mode` 그대로, push 출력에 `core` 객체 DROP이 없다. 같은 DB에서 `schemaFilter`를 뺀 설정으로 `drizzle-kit push --strict`(또는 `--verbose` dry 출력)를 돌려 `core` 테이블을 지우려 드는지 기록만 한다(필터가 왜 필수인지의 근거).
- [ ] **Step 3:** 두 테스트를 돌린다. **통과하면** ADR-0005 4장 끝에 `0단계 검증(2026-12-08): Better Auth Kysely 어댑터가 core 스키마에서 동작함, drizzle-kit schemaFilter ['public']로 core가 보존됨 — tests/compat`을 적는다. **실패하면** 멈추고 실패 출력을 사용자에게 보고한다. 대안(`public` + `core_` 접두어) 전환은 사용자 확인 뒤에 한다.
- [ ] **Step 4:** 커밋 `test(compat): verify Better Auth core schema and drizzle-kit public filter`.

### Task 10: `@sillplate/http` — 중립 핸들러와 오류

**Files:**
- Create: `packages/http/{package.json,tsconfig.json}`, `packages/http/src/{index.ts,problem.ts,request-id.ts,reserved.ts,core-routes.ts}`, `packages/http/test/{problem.test.ts,request-id.test.ts,core-routes.test.ts}`

**Interfaces:**
- Produces:
  - `class HttpProblem extends Error { constructor(init: { status: number; code: string; title: string; detail?: string; errors?: FieldError[]; extensions?: Record<string, unknown> }) }`, `type FieldError = { path: string; code: string; message: string }`.
  - `toProblemBody(err: unknown, ctx: { requestId: string; typeBaseUrl?: string }): { status: number; body: ProblemBody }` — `HttpProblem`은 그대로, `ZodError`는 400 `validation_failed`(`errors`의 `path`는 `.`로 이은 경로, `code`는 Zod 이슈 코드를 snake_case로), 그 밖은 500 `internal_error`(`detail` 없음, 스택·메시지 없음). `type`은 `typeBaseUrl ? \`${typeBaseUrl}/${code}\` : 'about:blank'`. `Content-Type: application/problem+json`.
  - `problems` 팩토리: `notFound()`, `unavailable(detail?)`, `unauthenticated()`, `permissionDenied()`, `conflict(detail?)` — ADR-0006 5.1의 상태·`code` 그대로.
  - `resolveRequestId(header: string | undefined): string` — `^[A-Za-z0-9._-]{1,128}$`이면 그대로, 아니면 새 UUIDv7(`uuid` 패키지 `v7`).
  - `RESERVED_PATHS: readonly string[]` = `['/api/v1/orgs', '/api/v1/me', '/api/v1/admin', '/api/auth', '/api/config', '/scim/v2', '/health', '/ready', '/.well-known']`. `isReservedPath(path: string): boolean` — 정확히 같거나 `<예약>/`로 시작. `assertNoReservedConflict(paths: string[], corePaths: string[])` — core가 등록한 경로를 뺀 나머지가 예약 경로면 `Error('예약 경로와 겹칩니다: <path>')`.
  - `type CoreHttpOptions = { publicConfig: () => Record<string, unknown>; readiness: ReadinessCheck[]; readinessTimeoutMs?: number /* 기본 2000 */ }`, `type ReadinessCheck = { name: string; check(): Promise<void> }`.
  - `createCoreHandlers(opts): { health(): CoreResponse; ready(): Promise<CoreResponse>; config(): CoreResponse }`, `type CoreResponse = { status: number; headers: Record<string, string>; body: unknown }`.
    - `health` → 200 `{ status: 'ok' }`.
    - `ready` → 모든 검사를 병렬로, 각각 `readinessTimeoutMs`로 끊는다. 모두 성공 200 `{ status: 'ready', checks: { <name>: 'ok' } }`, 하나라도 실패·시간 초과면 503 problem `unavailable`에 `checks: { <name>: 'ok' | 'failed' | 'timeout' }`(오류 메시지는 넣지 않는다).
    - `config` → 200 `publicConfig()`, `Cache-Control: no-store`.
  - `dbReadiness(pool, sources): ReadinessCheck[]` — `@sillplate/db`가 낸다(이 Task에서 `packages/db/src/readiness.ts`로 추가): `db`(`SELECT 1`), `migrations`(`getMigrationStatus`의 pending 0).

- [ ] **Step 1:** 실패 테스트:
  - `problem.test.ts`: `ZodError → 400 validation_failed with field errors`, `unknown error → 500 without internals`(본문 JSON에 원래 메시지 문자열이 없다), `type uses base url`, `HttpProblem keeps extensions`(402 `limit_exceeded` + `resource`).
  - `request-id.test.ts`: `keeps valid id`, `rejects malformed request id`(`'a'.repeat(200)`, `'x\ny'` → UUIDv7 형식, 원문과 다름).
  - `core-routes.test.ts`: `health ok`, `ready ok`, `ready reports failed check as 503`, `ready times out to 503`(영영 안 끝나는 검사, `readinessTimeoutMs: 50`, 200ms 안에 끝나고 `checks.x === 'timeout'`), `config is no-store`, `reserved conflict throws`(`/health/x` → 오류, `/api/v1/things` → 통과).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS 12개.
- [ ] **Step 5:** 커밋 `feat(http): add framework-neutral core handlers and problem details`.

### Task 11: Fastify·Hono 어댑터

**Files:**
- Create: `packages/http/src/fastify.ts`, `packages/http/src/hono.ts`, `packages/http/test/{fastify.test.ts,hono.test.ts}`
- Modify: `packages/http/package.json`(`exports`에 `./fastify`, `./hono`; `fastify`·`hono`는 선택 `peerDependencies`)

**Interfaces:**
- Consumes: Task 10.
- Produces:
  - `registerCore(app: FastifyInstance, opts: CoreHttpOptions & { typeBaseUrl?: string }): Promise<void>` — `onRequest`에서 요청 ID 결정, `request.id`와 응답 헤더 `X-Request-Id`에 둔다(Fastify `genReqId`·`requestIdHeader` 설정 대신 훅으로 통일). 세 경로 등록, `setErrorHandler`·`setNotFoundHandler`로 problem JSON, `onRoute`로 이후 서비스 라우트가 예약 경로면 등록 시점에 오류.
  - `mountCore(app: Hono, opts: …): void` — 같은 동작을 미들웨어·`app.onError`·`app.notFound`로. `checkRoutes(app: Hono): void` — 서비스가 라우트를 다 붙인 뒤 부른다(`app.routes`로 예약 경로 검사).
- 두 어댑터는 같은 테스트 표를 공유한다: `packages/http/test/adapter-cases.ts`에 `(name, request, expected)` 목록을 두고 두 파일이 돌린다.

- [ ] **Step 1:** 공유 케이스(각 어댑터에서): `GET /health 200`, `GET /api/config` 본문, `GET /ready` 실패 검사면 503 `application/problem+json`, `GET /nope` 404 `not_found` + `requestId`가 응답 헤더와 같음, 서비스 라우트가 `ZodError`를 던지면 400 `validation_failed`, 서비스 라우트가 `new Error('db password=x')`를 던지면 500이고 본문에 `password` 없음, 들어온 `X-Request-Id: abc`가 응답 헤더에 그대로. Fastify만: `app.get('/health/x')` 등록이 오류. Hono만: `checkRoutes`가 `/api/config/x`에서 오류. Fastify는 `app.inject`, Hono는 `app.request`.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS(케이스 수 × 2 + 2).
- [ ] **Step 5:** 커밋 `feat(http): add Fastify and Hono adapters`.

### Task 12: `@sillplate/telemetry` — pino 로그와 OpenTelemetry

**Files:**
- Create: `packages/telemetry/{package.json,tsconfig.json}`, `packages/telemetry/src/{index.ts,logger.ts,otel.ts,config.ts}`, `packages/telemetry/test/{logger.test.ts,otel.test.ts}`

**Interfaces:**
- Produces:
  - `telemetryConfig: ConfigFragment` — `OTEL_EXPORTER_OTLP_ENDPOINT`(선택 URL), `OTEL_SERVICE_NAME`(선택). OTel 표준 이름 그대로(ADR-0004 3장).
  - `createLogger(opts: { level: string; format: 'json' | 'pretty'; name: string }): pino.Logger` — `redact`: `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `*.password`, `*.secret`. `pretty`는 `pino-pretty` transport(의존성).
  - `startTelemetry(opts: { serviceName: string; serviceVersion: string; endpoint?: string; disabled?: boolean; spanProcessors?: SpanProcessor[] }): { shutdown(): Promise<void> }` — `endpoint`도 `spanProcessors`도 없거나 `disabled`면 SDK를 켜지 않고 no-op을 돌려준다(기본 OTLP 주소로 실패 로그를 쏟지 않게). 켜면 `NodeSDK` + `getNodeAutoInstrumentations()`(`fs` 계측 끔).
  - 앱은 계측 대상 모듈보다 먼저 `startTelemetry`를 불러야 하므로 기준 앱은 `node --import ./dist/instrument.js`로 띄운다(Task 13).
- [ ] **Step 1:** 실패 테스트: `logger redacts authorization header`(쓰기 스트림을 넘겨 로그 줄에 토큰 원문이 없다 — `createLogger`에 선택 인자 `destination?: pino.DestinationStream`을 둔다), `startTelemetry without endpoint is a no-op`, `records an http server span`(`InMemorySpanExporter` + `SimpleSpanProcessor`를 넘기고 시작 → **그 뒤에** `node:http`를 동적 import해 서버를 띄워 요청 → 내보낸 span 중 `kind === SpanKind.SERVER`가 하나 이상).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS 3개.
- [ ] **Step 5:** 커밋 `feat(telemetry): add pino logger and OpenTelemetry bootstrap`.

### Task 13: 기준 앱, Dockerfile, Compose, 서비스 템플릿

**Files:**
- Create: `examples/reference-app/{package.json,tsconfig.json,Dockerfile,compose.yaml,.env.example}`, `examples/reference-app/src/{config.ts,instrument.ts,server.ts,cli.ts}`, `examples/reference-app/test/{cli.test.ts,server.test.ts}`, `scripts/gen-config.ts`, `docs/guides/configuration.md`(생성물, 커밋), `templates/service/compose/compose.yaml`, `templates/service/ci/ci.yml`, `templates/service/helm/{Chart.yaml,values.yaml,templates/deployment.yaml,templates/service.yaml,templates/migrate-job.yaml}`, `templates/README.md`
- Modify: `.dockerignore`(새로), `.github/workflows/ci.yml`(`gen-check`, `image`, `smoke` 잡 채우기)

**Interfaces:**
- Consumes: Task 3~12의 공개 API 전부.
- Produces:
  - `src/config.ts`: `schema = mergeFragments([coreBase, encryptionConfig, dbConfig, telemetryConfig], z.object({ REFAPP_GREETING: env(z.string().default('hello'), { description: '기준 앱 인사말', public: 'greeting' }) }))`, `readConfig(env)`.
  - `src/cli.ts` 명령(인자 파싱은 `node:util` `parseArgs`): `serve`(기본), `migrate`, `migrate status`, `config check`. 종료 코드: 성공 0, 설정·마이그레이션 오류 1, 사용법 오류 2. 설정 오류는 `ConfigError` 메시지 그대로 stderr.
    - `serve`: 설정 → `createLogger` → `createDb` → `MIGRATE_ON_START`면 `runMigrations`, 아니면 `assertMigrationsApplied({ command: 'reference-app migrate' })` → 시작 로그에 DB 모드 → Fastify + `registerCore` + 서비스 라우트 `GET /api/v1/hello` → `{ message: REFAPP_GREETING }` → `listen({ host: HOST, port: PORT })`. `SIGTERM`·`SIGINT`에 `app.close()`·`pool.end()`·telemetry `shutdown()`.
    - `migrate`: `runMigrations({ sources: [coreDbSource] })`, 적용한 파일을 한 줄씩. `migrate status`: DB 모드 + 적용 수 + 남은 파일 목록.
    - `config check`: `formatConfigCheck` + DB에 3초 안에 닿으면 `DB 모드: roles|single`, 못 닿으면 `DB 모드: 확인 못 함(연결 실패)`(종료 코드에 영향 없음).
  - `scripts/gen-config.ts`: `examples/reference-app/.env.example`과 `docs/guides/configuration.md`(core 조각만, `renderConfigDocs`)를 쓴다. 루트 `gen` 스크립트가 부르고, CI `gen-check`는 `pnpm gen && git diff --exit-code`.
  - Dockerfile: `node:24-slim` 빌드 단계(corepack 없이 `npm i -g pnpm@10.0.0` — 이미지 안 일회성 설치는 패키지 매니저 규칙의 대상이 아님 — → `pnpm install --frozen-lockfile` → `pnpm turbo build --filter reference-app...` → `pnpm deploy --filter reference-app --prod /out`), 실행 단계 `node:24-slim`, `USER node`, `ENTRYPOINT ["node", "--import", "./dist/instrument.js", "./dist/cli.js"]`, `CMD ["serve"]`, `HEALTHCHECK`은 두지 않는다(Compose가 정한다).
  - `compose.yaml`: `postgres`(`postgres:16`, healthcheck `pg_isready`, named volume), `migrate`(같은 이미지, `command: ["migrate"]`, postgres healthy 뒤), `app`(`depends_on: migrate: condition: service_completed_successfully`, 포트 `3000:3000`, healthcheck `node -e "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"`). 비밀값은 `.env`(gitignore)에서, 저장소에는 `.env.example`만.
  - 템플릿: `templates/service/compose/compose.yaml`은 기준 앱 Compose의 일반형(이미지 이름 `${SERVICE_IMAGE}`). CI 템플릿 `templates/service/ci/ci.yml`은 이 저장소 `ci.yml`의 서비스용 일반형(린트·타입·테스트·멀티 아키텍처 이미지 빌드, 가이드 11.2 「templates/ — Compose, Helm, CI」). Helm은 **골격만**: `Chart.yaml`(apiVersion v2, version 0.0.0), `values.yaml`(image, env, secrets 참조), Deployment·Service·마이그레이션 Job(`helm.sh/hook: pre-install,pre-upgrade`). `helm lint`가 통과해야 한다.
- [ ] **Step 1:** 실패 테스트:
  - `cli.test.ts`(Testcontainers): `config check exits 1 listing all issues`(빈 환경 → 종료 코드 1, stderr에 `PUBLIC_URL`·`DATABASE_URL`·`SECRET_ENCRYPTION_KEYS`), `serve refuses with pending migrations`(종료 코드 1, 메시지 `먼저 실행하세요: reference-app migrate`), `migrate then migrate status shows none pending`. 자식 프로세스를 띄우지 않고 `runCli(argv: string[], env: Record<string, string | undefined>, io: { out(line: string): void; err(line: string): void }): Promise<number>`를 직접 불러 검사한다(`cli.ts`는 그것을 감싼 진입점).
  - `server.test.ts`: `buildServer(deps)`를 `inject`로 — `/health` 200, `/api/config`가 `{ deploymentMode, publicUrl, greeting }`만, `/api/v1/hello` 200, `/ready` 200(마이그레이션 적용 DB).
- [ ] **Step 2:** FAIL. **Step 3:** 구현(`buildServer(deps: { config; pool; logger }): Promise<FastifyInstance>`, `runCli`). **Step 4:** PASS.
- [ ] **Step 5:** `pnpm gen` → `.env.example`·`docs/guides/configuration.md` 생성, 두 번 돌려도 `git diff` 없음.
- [ ] **Step 6:** 로컬 Compose 확인(완료 기준). `cp .env.example .env`에 값 채우고 `docker compose -f examples/reference-app/compose.yaml up --build --wait` → `curl -fsS localhost:3000/health`, `/ready`, `/api/config` 세 개 모두 200과 본문을 기록 → `docker compose ... down -v`(볼륨까지).
- [ ] **Step 7:** CI 잡 채우기: `gen-check`; `image`는 `docker/setup-qemu-action` + `setup-buildx-action` + `build-push-action`(`platforms: linux/amd64,linux/arm64`, `push: false`); `smoke`는 Step 6을 스크립트(`scripts/smoke.sh`)로. `helm lint templates/service/helm`도 `smoke` 잡에.
- [ ] **Step 8:** 커밋 `feat(example): add reference app with Compose, Dockerfile and service templates`.

### Task 14: 문서 마무리와 전체 검증

**Files:**
- Modify: `README.md`(public-docs 스택 「README 구조와 섹션」·「README 템플릿」 순서: 제목·한 줄 설명, Overview, Features(지금 되는 것만), Installation(요구 사항: Node 24, pnpm, Docker), Quick Start(기준 앱 Compose 3줄 + curl), Documentation(`docs/guides/` 링크만), Contributing(DCO), License), `.ruler/50-project.md`(검증·실행 명령 색인), `docs/ops/stage0-handoff.md`는 그대로 둔다(0단계 병합 뒤 지운다)
- Create: `.changeset/*.md`(각 공개 패키지 `minor` 0.1.0 첫 릴리스 메모)

- [ ] **Step 1:** README를 쓴다. 언어 전환 줄은 한국어 README 하나뿐이면 두지 않는다(public-docs 「다국어 문서」 확인 후 결정, 영어 README가 필요하다고 나오면 사용자에게 묻는다).
- [ ] **Step 2:** `pnpm exec guideline apply` 후 전체 검증: `pnpm fmt:check && pnpm lint && pnpm typecheck && pnpm test && pnpm gen && git diff --exit-code && pnpm build`. 테스트 실행 개수를 출력에서 세어 기록(0이면 실패로 본다).
- [ ] **Step 3:** 인계 문서 3장 세 항목이 각 테스트로 확인됐는지 표로 정리해 PR 설명 초안에 넣는다(Better Auth core 스키마 → Task 9, drizzle-kit 필터 → Task 9, RLS 교차 테넌트 → Task 8).
- [ ] **Step 4:** 커밋 `docs: write README and changesets for stage 0`.

## 이 계획 밖(사람이 할 일)

- GitHub 저장소 설정: Renovate 앱과 DCO 앱 설치, 브랜치 보호(`ci` 잡들과 `DCO` 검사 필수).
- npmjs.com `@sillplate` org 생성과 배포 워크플로(첫 배포 때). 0단계는 changesets 설정과 메모까지만.
