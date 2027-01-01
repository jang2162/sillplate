# 서비스 시작 템플릿

sillplate 패키지로 만드는 서비스 저장소에 복사해 쓰는 배포·CI 시작점입니다. 동작하는 예는 기준 앱(`examples/reference-app/`)에 있고, 템플릿은 그 일반형입니다.

| 경로 | 서비스 저장소에 둘 자리 | 내용 |
| --- | --- | --- |
| `service/compose/compose.yaml` | `deploy/compose/` | 셀프호스트용 Compose. `postgres` → `migrate` → `grant` → `app` 순서로 뜬다. 가운데 둘은 한 번 실행하고 끝난다 |
| `service/compose/preflight.sh` | `deploy/compose/` | 배포 전 검사. 옛 서버를 켜 둔 채 새 이미지로 설정을 검사한다 |
| `service/compose/compose.external-db.yaml` | `deploy/compose/` | 이미 있는 PostgreSQL에 붙는 Compose. `compose.yaml` 대신 쓴다 |
| `service/helm/` | `deploy/helm/` | Helm 차트 골격. Deployment, Service, 설치·업그레이드 전 마이그레이션 Job |
| `service/ci/ci.yml` | `.github/workflows/ci.yml` | 린트, 타입 검사, 테스트, 두 아키텍처(amd64·arm64) 이미지 빌드 |

## 이미지가 지켜야 할 약속

템플릿은 서비스 이미지가 기준 앱과 같은 명령을 낸다고 가정합니다.

- `ENTRYPOINT`가 서비스 CLI이고, 명령 `serve`(기본), `migrate`, `migrate status`, `config check`, `config check --compose <서비스>`, `grant-app-login <로그인>`을 받는다. `@sillplate/auth`를 쓰면 `setup key`와 `admin …`도 받는다. 구현은 기준 앱의 `src/cli.ts`를 본다.
- 컨테이너 포트는 `3000`이고 `/health`(살아 있음)와 `/ready`(DB·마이그레이션 준비됨)를 낸다.
- 설정은 환경 변수로만 받는다. 변수 목록은 [core 공통 설정](../docs/guides/configuration.md)과 서비스의 설정 문서에 있다.
- 비루트 사용자 `node`(UID 1000)로 실행한다.

## Compose

```bash
cp .env.example .env    # 서비스의 설정 스키마에서 생성한 예시. PUBLIC_URL, AUTH_SECRET, SECRET_ENCRYPTION_KEYS 등을 채운다
SERVICE_IMAGE=ghcr.io/<조직>/<서비스>:<태그> POSTGRES_PASSWORD=<비밀번호> docker compose up -d --wait
```

파일을 복사한 뒤 DB 로그인 `service_app`과 DB의 네트워크 이름 `service-db`를 서비스 이름으로 바꿉니다(`notes_app`, `notes-db`).

`AUTH_SECRET`은 `openssl rand -base64 32`로, `SECRET_ENCRYPTION_KEYS`는 `echo "k1:$(openssl rand -base64 32)"`로 만듭니다. 호스트 포트는 `SERVICE_HOST_PORT`(기본 `3000`)로 바꿉니다.

`app`의 `stop_grace_period`는 30초입니다. 종료 신호를 받은 서버가 진행 중인 요청을 끝낼 시간입니다. 서비스에서 가장 오래 걸리는 요청의 종료 상한보다 길게 고칩니다.

### 첫 설정

`@sillplate/auth`를 쓰는 서비스는 처음 뜰 때 로그에 링크를 냅니다. 24시간 안에 한 번 열어 조직 이름과 관리자 계정을 정합니다.

```bash
docker compose logs app                                                  # `/setup#`이 든 줄
docker compose run --rm --no-deps app setup key                          # 새 링크. 앞의 것은 무효가 된다
docker compose run --rm --no-deps app admin reset-link <사용자 이름>     # 비밀번호를 잃었을 때
docker compose run --rm --no-deps app admin reset-link <사용자 이름> --reset-2fa    # 인증 기기와 복구 코드까지 잃었을 때
docker compose run --rm --no-deps app admin sign-in-policy password-and-second-factor    # 모든 계정에 2단계 인증을 요구할 때
```

- **프록시 뒤에 두면 `.env`의 `TRUST_PROXY`에 그 주소나 대역을 적습니다.** 빠뜨리면 모든 사람이 프록시의 주소 하나로 보여, 남이 틀린 비밀번호로 다른 사람의 새 브라우저까지 막을 수 있습니다. 서버의 로그와 `preflight.sh`가 경고합니다. 막혀도 `admin reset-link`는 됩니다.
- 로그를 여럿이 보는 곳에서는 링크 대신 명령으로 관리자를 만듭니다. 키가 로그에 나오지 않습니다.

  ```bash
  docker compose run --rm app admin create <사용자 이름>    # DB와 마이그레이션까지 함께 준비한다
  docker compose up -d --wait
  ```

### 올리기 전에 검사하기

`docker compose up`은 새 컨테이너를 만들면서 옛 서버를 먼저 내립니다. 새 버전이 설정 때문에 뜨지 못하면 그때는 이미 서버가 멈춘 뒤입니다. 그래서 옛 서버를 켜 둔 채 먼저 검사합니다.

```bash
export SERVICE_IMAGE=<새 이미지> POSTGRES_PASSWORD=<비밀번호>    # .env에 적어 두었으면 필요 없다
sh preflight.sh && docker compose up -d --wait
```

- `.env`, `env_file`, override 파일을 모두 합친 설정을 새 이미지의 `config check --compose app`으로 봅니다. 파일 하나만 보면 override에 남은 옛 변수 이름을 놓칩니다.
- 인자는 `docker compose`에 그대로 넘깁니다. `up`에 `-f`나 `-p`를 주면 여기에도 같은 것을 줍니다.
- `_FILE`로 받는 시크릿은 컨테이너 안에만 있어 검증하지 못하고 경고로 알립니다. DB 비밀번호, 볼륨, 데이터 폴더도 보지 않습니다.
- 합친 설정에는 시크릿이 있습니다. `docker compose config`의 출력을 파일이나 CI 로그에 남기지 않습니다.

### 이미 있는 PostgreSQL 쓰기

`.env`의 `DATABASE_URL`에 주소를 적고 다른 파일로 띄웁니다. PostgreSQL은 16 이상이어야 합니다. 첫 `migrate`의 로그인이 DB 모드를 정하고 나중에 바꿀 수 없으므로, 슈퍼유저를 쓸 수 있으면 슈퍼유저로 실행합니다(ADR-0008 「DB 모드」).

```bash
docker compose -f compose.external-db.yaml up -d --wait
```

### DB 비밀번호

- `compose.yaml`의 비밀번호 변수는 `POSTGRES_PASSWORD` 하나입니다. 두 로그인(`postgres`, `service_app`)이 함께 씁니다. 이미 있는 볼륨에서는 이 값을 바꿔도 `postgres`의 비밀번호가 바뀌지 않습니다. `ALTER ROLE postgres PASSWORD …`로 먼저 바꾸고 나서 변수를 고칩니다.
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

시크릿(`DATABASE_URL`, `AUTH_SECRET`, `SECRET_ENCRYPTION_KEYS` 등)은 차트가 만들지 않습니다. `values.yaml`의 `secrets.existingSecret` 이름으로 Secret을 먼저 만들어 두고 설치합니다. 마이그레이션 Job이 설치 전에 돌면서 그 Secret을 읽습니다.

```bash
helm lint deploy/helm
helm upgrade --install <릴리스> deploy/helm --set image.repository=ghcr.io/<조직>/<서비스> --set image.tag=<태그>
```

## 앱 전용 DB 로그인

서버가 슈퍼유저로 접속하면 `withTenant`를 빠뜨린 쿼리가 오류 없이 모든 조직의 행을 읽습니다. 그래서 `compose.yaml`의 `app`은 처음부터 권한이 적은 로그인으로 뜹니다. `grant`가 그 로그인을 만들고, 비밀번호를 `POSTGRES_PASSWORD`로 맞추고, 권한을 줍니다. DB 모드가 `roles`여야 합니다.

서비스의 `grant-app-login` 명령은 `@sillplate/db`의 `grantAppLogin`을 부릅니다. `withTenant` 밖에서 읽고 쓰는 테이블만 적습니다. 마이그레이션 도구의 기록 테이블과 `@sillplate/auth`의 테이블이 여기에 듭니다.

```ts
await grantAppLogin({
  pool,
  login,
  // 주소에 비밀번호가 없을 때만 PGPASSWORD로 로그인을 만들고 맞춘다. 로그인마다 비밀번호가 따로인 설치는 건드리지 않는다.
  password: new URL(config.DATABASE_URL).password === '' ? process.env.PGPASSWORD : undefined,
  grants: [
    ...authGrants, // @sillplate/auth. 계정, 세션, 첫 설정의 표
    { tables: ['public.kysely_migration'], privileges: ['SELECT'] },
  ],
})
```

`org_id`가 있는 테이블은 거절합니다. 권한을 주면 `withTenant`를 빠뜨린 쿼리가 드러나지 않습니다. 멤버 목록처럼 조직을 정하기 전에 읽는 테이블만 `beforeOrg: true`를 적습니다.

### 이미 있는 PostgreSQL에서

`compose.external-db.yaml`에는 `grant`가 없습니다. 로그인을 직접 만들고 권한을 준 뒤 `SERVICE_APP_DATABASE_URL`에 그 로그인의 주소를 적습니다.

```sql
CREATE ROLE notes_app LOGIN PASSWORD '<비밀번호>';
```

```bash
docker compose -f compose.external-db.yaml run --rm migrate grant-app-login notes_app
```

앱의 로그인으로 접속해 우회 권한이 없는지 봅니다. `f`여야 합니다.

```sql
SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user;
```

이 로그인으로는 마이그레이션을 실행할 수 없습니다. `MIGRATE_ON_START=true`와 함께 쓰지 않습니다. Helm 차트는 `migrate`와 `app`이 같은 Secret을 읽으므로, 나누려면 Deployment의 `envFrom`을 다른 Secret으로 바꿉니다.

### 앞 템플릿에서 옮기기

앞 템플릿은 `app`이 슈퍼유저로 접속했고 `SERVICE_APP_DB_USER`와 `SERVICE_APP_DB_PASSWORD`로 바꿨습니다. 두 변수는 없어졌습니다. 새 파일로 `up`하면 `grant`가 이미 있는 볼륨에도 로그인을 만듭니다. 직접 만든 로그인이 있으면 그 이름을 `service_app` 자리에 적습니다. 비밀번호는 `POSTGRES_PASSWORD`로 바뀝니다.

규칙과 까닭은 [ADR-0010](../docs/adr/0010-adopting-existing-services.md) 「앱 전용 DB 로그인」에 있습니다.
