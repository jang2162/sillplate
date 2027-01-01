<!-- source: README.md @ blob 006375740eee (git hash-object README.md) -->
[English](README.md) | **한국어**

# sillplate

SaaS 서비스를 만드는 개발자를 위한 공통 TypeScript 라이브러리 모음(`@sillplate/*`)

## 소개

여러 SaaS 서비스는 설정 검증, DB 마이그레이션, 테넌트 격리, HTTP 오류 형식, 로그·트레이스를 서비스마다 다시 만듭니다. sillplate는 이 공통 기반을 패키지로 나눠 서비스가 같은 규칙을 그대로 가져다 쓰게 합니다. Node.js와 PostgreSQL로 서비스를 만들고 셀프호스트와 클라우드를 함께 지원하려는 팀을 위한 것입니다. 추가 인프라가 필요한 구성과 달리, 이것으로 만든 서비스는 컨테이너 하나와 PostgreSQL 하나로 돌아가며 Redis가 필수가 아닙니다.

## 주요 기능

- 환경 변수 스키마 하나로 설정을 검증하고, 틀린 항목을 한꺼번에 알려 줍니다.
- 같은 스키마에서 `.env.example`과 설정 문서를 생성해 문서와 코드가 어긋나지 않게 합니다.
- PostgreSQL 마이그레이션을 `core` 스키마에 기록하고, 동시 실행을 잠금으로 막습니다.
- 행 수준 보안(RLS)으로 조직 데이터를 격리하고, `withTenant`·`withSystem`으로 안전하게 접근합니다.
- Fastify와 Hono에 `/health`, `/ready`, `/api/config`와 RFC 9457 오류 형식을 붙입니다.
- 직접 설치한 서버를 로그에 나온 일회용 설정 링크로 시작하고, 비밀번호, 인증 앱, 패스키로 로그인합니다(`@sillplate/auth`).
- 요청 ID를 로그와 오류 응답에 남기고, OpenTelemetry 자동 계측으로 트레이스를 보냅니다.
- Testcontainers로 실제 PostgreSQL에서 테스트합니다.

## 설치

요구 사항: Node.js 24 이상, pnpm, PostgreSQL 16 이상

서비스에 패키지를 설치하세요.

```bash
pnpm add @sillplate/config @sillplate/db @sillplate/http @sillplate/telemetry
pnpm add -D @sillplate/testing
```

설치를 확인하세요. `ok`가 출력됩니다.

```bash
node -e "import('@sillplate/config').then(() => console.log('ok'))"
```

`@sillplate/http`를 쓰려면 서비스에 Fastify 5나 Hono 4도 있어야 합니다. 처음부터 세우는 순서는 [서비스 시작 가이드](docs/guides/service-setup.md)에 있습니다.

### 저장소에서 작업하기

빠른 시작의 기준 앱을 돌리거나 기여하려면 저장소를 클론하세요.

요구 사항: Node.js 24 이상, pnpm, mise(고정된 Node.js와 pnpm을 설치), Docker(기준 앱 실행과 DB 테스트에 필요)

```bash
mise trust && mise install
pnpm install
```

설치를 확인하세요. 성공하면 아무것도 출력하지 않습니다.

```bash
pnpm typecheck
```

## 빠른 시작

기준 앱(`examples/reference-app`)을 Docker Compose로 띄우세요.

1. 필수 설정을 채운 `.env`를 만드세요.

   ```bash
   sed -e 's|^PUBLIC_URL=.*|PUBLIC_URL=http://localhost:3000|' \
     -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(openssl rand -base64 32)|" \
     -e "s|^SECRET_ENCRYPTION_KEYS=.*|SECRET_ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)|" \
     examples/reference-app/.env.example > examples/reference-app/.env
   ```

2. PostgreSQL, 마이그레이션, 앱을 차례로 띄우세요.

   ```bash
   docker compose -f examples/reference-app/compose.yaml up --build --wait
   ```

3. 상태를 확인하세요.

   ```bash
   curl http://localhost:3000/ready
   ```

   ```json
   {"status":"ready","checks":{"db":"ok","migrations":"ok"}}
   ```

끝나면 볼륨까지 지우세요.

```bash
docker compose -f examples/reference-app/compose.yaml down -v
```

## 설정

core 공통 환경 변수는 [core 공통 설정](docs/guides/configuration.md) 문서에 표로 있습니다. 기준 앱은 `PUBLIC_URL`, `AUTH_SECRET`, `SECRET_ENCRYPTION_KEYS`를 반드시 요구합니다.

## 문서

- [전체 가이드](docs/guides/saas-guidelines.md)
- [core 공통 설정](docs/guides/configuration.md)
- [서비스 시작 가이드](docs/guides/service-setup.md)
- [첫 설정 계약](docs/guides/setup-contract.md)

## 기여하기

이슈와 풀 리퀘스트를 환영합니다. 외부 기여의 모든 커밋에 DCO 서명(`git commit -s`)이 필요합니다. 자세한 내용은 [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.

## 라이선스

MIT License. 자세한 내용은 [LICENSE](LICENSE)를 보세요.
