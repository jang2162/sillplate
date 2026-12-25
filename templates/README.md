# 서비스 시작 템플릿

sillplate 패키지로 만드는 서비스 저장소에 복사해 쓰는 배포·CI 시작점입니다. 동작하는 예는 기준 앱(`examples/reference-app/`)에 있고, 템플릿은 그 일반형입니다.

| 경로 | 서비스 저장소에 둘 자리 | 내용 |
| --- | --- | --- |
| `service/compose/compose.yaml` | `deploy/compose/` | 셀프호스트용 Compose. `postgres` → `migrate`(한 번 실행) → `app` 순서로 뜬다 |
| `service/compose/compose.external-db.yaml` | `deploy/compose/` | 이미 있는 PostgreSQL에 붙는 Compose. `compose.yaml` 대신 쓴다 |
| `service/helm/` | `deploy/helm/` | Helm 차트 골격. Deployment, Service, 설치·업그레이드 전 마이그레이션 Job |
| `service/ci/ci.yml` | `.github/workflows/ci.yml` | 린트, 타입 검사, 테스트, 두 아키텍처(amd64·arm64) 이미지 빌드 |

## 이미지가 지켜야 할 약속

템플릿은 서비스 이미지가 기준 앱과 같은 명령을 낸다고 가정합니다.

- `ENTRYPOINT`가 서비스 CLI이고, 명령 `serve`(기본), `migrate`, `migrate status`, `config check`를 받는다.
- 컨테이너 포트는 `3000`이고 `/health`(살아 있음)와 `/ready`(DB·마이그레이션 준비됨)를 낸다.
- 설정은 환경 변수로만 받는다. 변수 목록은 [core 공통 설정](../docs/guides/configuration.md)과 서비스의 설정 문서에 있다.
- 비루트 사용자 `node`(UID 1000)로 실행한다.

## Compose

```bash
cp .env.example .env    # 서비스의 설정 스키마에서 생성한 예시. PUBLIC_URL, SECRET_ENCRYPTION_KEYS 등을 채운다
SERVICE_IMAGE=ghcr.io/<조직>/<서비스>:<태그> POSTGRES_PASSWORD=<비밀번호> docker compose up -d --wait
```

`SECRET_ENCRYPTION_KEYS`는 `echo "k1:$(openssl rand -base64 32)"`로 만듭니다. 호스트 포트는 `SERVICE_HOST_PORT`(기본 `3000`)로 바꿉니다.

`app`의 `stop_grace_period`는 30초입니다. 종료 신호를 받은 서버가 진행 중인 요청을 끝낼 시간입니다. 서비스에서 가장 오래 걸리는 요청의 종료 상한보다 길게 고칩니다.

### 이미 있는 PostgreSQL 쓰기

`.env`의 `DATABASE_URL`에 주소를 적고 다른 파일로 띄웁니다. PostgreSQL은 16 이상이어야 합니다. 첫 `migrate`의 로그인이 DB 모드를 정하고 나중에 바꿀 수 없으므로, 슈퍼유저를 쓸 수 있으면 슈퍼유저로 실행합니다(ADR-0008 「DB 모드」).

```bash
docker compose -f compose.external-db.yaml up -d --wait
```

### DB 비밀번호

- `compose.yaml`은 비밀번호를 주소에 넣지 않고 `PGPASSWORD`로 넘깁니다. `@`, `/`, `:`, `#`, `%`가 있어도 그대로 씁니다.
- `DATABASE_URL`에 직접 적는 비밀번호는 퍼센트 인코딩합니다.

  ```bash
  node -p 'encodeURIComponent(process.argv[1])' '<비밀번호>'
  ```

- `.env`에 적는 값에 `$`가 있으면 작은따옴표로 감쌉니다. 감싸지 않으면 Compose가 변수로 읽습니다.

### 앞 버전으로 되돌리기

앞 버전의 `migrate`는 새 스키마를 거부하므로 `app`만 띄웁니다. 바로 앞 릴리스까지만 되돌립니다(ADR-0005 「앞 버전의 앱과 새 스키마」).

```bash
SERVICE_IMAGE=<앞 버전> docker compose up -d --no-deps app
```

## Helm

시크릿(`DATABASE_URL`, `SECRET_ENCRYPTION_KEYS` 등)은 차트가 만들지 않습니다. `values.yaml`의 `secrets.existingSecret` 이름으로 Secret을 먼저 만들어 두고 설치합니다. 마이그레이션 Job이 설치 전에 돌면서 그 Secret을 읽습니다.

```bash
helm lint deploy/helm
helm upgrade --install <릴리스> deploy/helm --set image.repository=ghcr.io/<조직>/<서비스> --set image.tag=<태그>
```

## 앱 전용 DB 로그인

Compose 템플릿의 기본값은 `migrate`와 `app`이 모두 `postgres` 슈퍼유저로 접속합니다. 첫 `migrate`가 역할(`app_owner`, `app_user`, `app_system`)을 만들어 DB 모드는 `roles`가 되지만, 슈퍼유저 로그인은 `withTenant` 밖에서 RLS를 우회합니다. 운영에서는 `app`을 다른 로그인으로 띄웁니다. DB 모드가 `roles`이고 `@sillplate/db`가 0.2.0 이상이어야 합니다.

1. `migrate`를 한 번 실행한 뒤, 같은 로그인으로 앱 로그인을 만듭니다.

   ```sql
   CREATE ROLE notes_app LOGIN PASSWORD '<비밀번호>';
   SELECT core.grant_app_login('notes_app');
   ```

2. 서비스가 `withTenant` 밖에서 읽고 쓰는 테이블의 권한을 줍니다. 마이그레이션 도구의 기록 테이블과 로그인·세션 테이블이 여기에 듭니다. 조직 테이블은 주지 않습니다. `withTenant` 안에서만 `app_user`의 권한으로 열립니다.

   ```sql
   GRANT SELECT ON public.kysely_migration TO notes_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.sessions TO notes_app;
   ```

3. `app`에만 그 로그인을 줍니다. `migrate`는 그대로 둡니다.

   | 파일 | 변수 |
   | --- | --- |
   | `compose.yaml` | `SERVICE_APP_DB_USER`, `SERVICE_APP_DB_PASSWORD` |
   | `compose.external-db.yaml` | `SERVICE_APP_DATABASE_URL` |

4. 앱의 로그인으로 접속해 우회 권한이 없는지 봅니다. `f`여야 합니다.

   ```sql
   SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user;
   ```

이 로그인으로는 마이그레이션을 실행할 수 없습니다. `MIGRATE_ON_START=true`와 함께 쓰지 않습니다. Helm 차트는 `migrate`와 `app`이 같은 Secret을 읽으므로, 나누려면 Deployment의 `envFrom`을 다른 Secret으로 바꿉니다.

규칙과 까닭은 [ADR-0010](../docs/adr/0010-adopting-existing-services.md) 「앱 전용 DB 로그인」에 있습니다.
