# 서비스 시작 템플릿

sillplate 패키지로 만드는 서비스 저장소에 복사해 쓰는 배포·CI 시작점입니다. 동작하는 예는 기준 앱(`examples/reference-app/`)에 있고, 템플릿은 그 일반형입니다.

| 경로 | 서비스 저장소에 둘 자리 | 내용 |
| --- | --- | --- |
| `service/compose/compose.yaml` | `deploy/compose/` | 셀프호스트용 Compose. `postgres` → `migrate`(한 번 실행) → `app` 순서로 뜬다 |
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

## Helm

시크릿(`DATABASE_URL`, `SECRET_ENCRYPTION_KEYS` 등)은 차트가 만들지 않습니다. `values.yaml`의 `secrets.existingSecret` 이름으로 Secret을 먼저 만들어 두고 설치합니다. 마이그레이션 Job이 설치 전에 돌면서 그 Secret을 읽습니다.

```bash
helm lint deploy/helm
helm upgrade --install <릴리스> deploy/helm --set image.repository=ghcr.io/<조직>/<서비스> --set image.tag=<태그>
```

## DB 로그인 주의

Compose 템플릿은 `migrate`와 `app`이 모두 postgres 슈퍼유저로 접속합니다. 첫 `migrate`가 역할(`app_owner`, `app_user`, `app_system`)을 만들어 DB 모드는 `roles`가 되지만, 슈퍼유저 로그인은 `withTenant` 밖에서 RLS를 우회합니다. 운영에서는 `app`을 슈퍼유저가 아닌 로그인으로 띄워야 하며, 로그인을 나누는 방법은 1단계에서 정합니다.
