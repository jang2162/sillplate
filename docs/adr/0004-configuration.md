# ADR-0004 설정 규칙

- 상태: **결정됨** (2026-12-07, 「결정 기록」의 항목 모두 제안대로 확정. 2026-12-25 「서비스가 core 변수를 넓히는 법」 추가, `TRUST_PROXY` 검증 개정, 2026-12-26 「옛 이름은 거절한다」·「배포 전 검사」 추가, 오류의 종류와 오타 경고 개정, 2027-01-01 `INITIAL_ADMIN_*` 삭제, 「없어진 이름은 경고만 한다」 추가)
- 날짜: 2026-12-07 (개정 2026-12-25, 2026-12-26, 2027-01-01)
- 관련: saas-guidelines 「배포 모드」, 「저장소·코드 분리 정책」의 「규칙」(이미지 하나), 「공통 기능 배치」의 「공개」(`config`, `instance-admin`), 「AWS 인프라」의 「원칙」(시크릿 주입), ADR-0002(「DB 밖의 데이터와 core 공통 요구 사항」), ADR-0003(보존·IP 설정)

## 1. 맥락

- 클라우드와 셀프호스트가 **같은 이미지**를 쓰고, 차이는 설정으로만 만든다(saas-guidelines 「저장소·코드 분리 정책」의 「규칙」).
- 셀프호스트 사용자가 직접 설정을 쓰므로, 잘못된 설정은 시작할 때 바로 알려 줘야 한다.
- core 패키지 여러 개가 각자 설정을 갖고, 서비스가 그것을 합쳐 쓴다.
- 현재 5개 서비스의 환경 변수 이름 규칙이 서로 다르다.
  - 접두어 없음: ERDD의 `DATABASE_URL`, `ADMIN_EMAIL`
  - 서비스 접두어: mintage-stamp의 `MINTAGE_PUBLIC_URL`, keyring-notes의 `KEYRING_PUBLIC_URL`
  - 혼합: dodok.chat의 `DODOK_WORKSPACE_NAME`과 `S3_BUCKET`

## 2. 설정의 두 종류

| 종류 | 예 | 출처 | 바꾸려면 |
|---|---|---|---|
| **배포 설정** | DB 주소, 공개 URL, 비밀 키, 배포 모드, 스토리지 종류 | 환경 변수 (+ `_FILE`) | 재시작 |
| **운영 설정** | SMTP 서버, 가입 정책, 감사 로그 보존 기간, 웹훅 사설망 허용 | DB + 셀프호스트 관리자 화면(`instance-admin`) | 화면에서 즉시 |

- 운영 설정도 환경 변수로 줄 수 있다. **환경 변수가 있으면 환경 변수가 이긴다.** 관리자 화면에는 "환경 변수로 고정됨"이라고 표시하고 수정할 수 없게 한다(Docker·Helm으로 선언적으로 관리하는 사용자를 위해).
- 설정 파일(YAML 등)은 두지 않는다.

## 3. 환경 변수 이름 규칙

| 구분 | 규칙 | 예 |
|---|---|---|
| 업계 표준 | 그대로 쓴다 | `DATABASE_URL`, `PORT`, `HOST`, `NODE_ENV`, `TZ`, `OTEL_EXPORTER_OTLP_ENDPOINT` |
| core 공통 | **접두어 없이 기능 영역 이름**으로 시작 | `PUBLIC_URL`, `AUTH_SECRET`, `SMTP_HOST`, `STORAGE_DRIVER`, `S3_BUCKET`, `AUDIT_RETENTION_DAYS` |
| 클라우드 전용 | `PLATFORM_` | `PLATFORM_URL`, `PLATFORM_SERVICE_ID`, `PLATFORM_CREDENTIAL` |
| 서비스 고유 | **`<서비스>_` 접두어** | `WIREBOUND_THEME_DIR`, `DODOK_BRIDGE_URL`, `MINTAGE_WORKERS` |

- core 공통 변수는 모든 서비스에서 이름이 같다. 그래서 core에 설정 문서를 한 번만 쓰고, 셀프호스트 템플릿(Compose·Helm)을 재사용할 수 있다.
- 서비스 고유 변수는 접두어로 core 변수와 충돌하지 않게 한다.
- 대문자와 `_`만 쓴다. 불리언은 `true`/`false`, 기간은 단위를 이름에 넣는다(`_DAYS`, `_SECONDS`, `_HOURS`).

### 3.1 옛 이름은 거절한다

서비스가 변수의 이름을 바꾸면(core를 도입하며 `MINTAGE_PUBLIC_URL`을 `PUBLIC_URL`로 바꾸는 경우 등) **옛 이름을 받지 않는 것이 기본이다.** `checkConfig`·`loadConfig`의 `renamed`에 옛 이름과 새 이름의 표를 준다.

| 상황 | 동작 |
|---|---|
| 옛 이름에만 값이 있음 | `renamed` 오류로 시작하지 않고 새 이름을 알린다. 새 이름이 비었다는 오류를 함께 내지 않는다 |
| 새 이름에 다른 값이 있음 | `renamed` 오류. 어느 쪽이 맞는지 앱이 고르지 않는다 |
| 새 이름에 같은 값이 있음 | 경고만 한다. 잃는 것이 없는데 멈추면 override 파일에 남은 한 줄이 서버를 내린다 |
| 옛 이름이 빈 값 | 없는 것으로 본다 |

- **받지 않는 까닭:** 이름 둘을 함께 받으면 어느 값이 쓰이는지 운영자가 알기 어렵고, 옛 이름을 언제 지울지가 미뤄진다. 말없이 무시하면 닫아 둔 서버가 기본값으로 열릴 수 있다.
- 거절은 배포를 멈추므로 「배포 전 검사」와 함께 쓴다.
- 이미 넓게 배포해 한 번에 바꾸게 할 수 없으면 별칭(`aliases`)을 고를 수 있다. 다음 메이저 전까지 받고 경고를 남긴다. 한 이름에 둘을 함께 쓰지 않는다.

### 3.2 없어진 이름은 경고만 한다

새 이름 없이 없어진 변수(로그인에 쓰던 관리자 토큰 등)는 `retired`에 옛 이름과 까닭을 적는다. 값이 있어도 서버는 뜨고, 쓰지 않는다는 경고를 남긴다.

- **거절하지 않는 까닭:** 옮겨 적을 새 이름이 없고, 앞 버전으로 되돌릴 때 그 줄이 필요하다.
- **말없이 넘기지 않는 까닭:** 지웠다고 생각한 비밀이 `.env`에 남는다.
- 경고에는 이름과 까닭만 쓴다. 값은 쓰지 않는다. 없어진 변수는 스키마에 없어 시크릿인지 알 수 없다.
- 값이 없으면 기본값으로 열리는 설정에는 쓰지 않는다. 그런 변수를 없앨 때는 닫힌 쪽으로 옮긴 것을 먼저 확인한다.

### 3.3 서비스가 core 변수를 넓히는 법

서비스는 `extendFragment`로 core 조각에 두 가지만 더할 수 있다. 이름, 검증, 시크릿·공개 여부는 core가 정한 대로다.

| 더하는 것 | 규칙 |
|---|---|
| `aliases` | 서비스의 옛 이름. 다음 메이저 전까지 받고 경고를 남긴다. 기본은 거절이다(「옛 이름은 거절한다」) |
| `selfhostDefault` | `DEPLOYMENT_MODE`가 `cloud`가 아닐 때만 쓰는 기본값. 이미 설치한 셀프호스트가 새 필수 변수 때문에 뜨지 않거나, 바인딩 주소가 말없이 바뀌는 것을 막는다 |

- `cloud`에서는 core의 규칙이 그대로다. `PUBLIC_URL`은 여전히 필수다. 우리가 운영하는 클라우드에서 빠진 설정이 기본값에 가려지면 안 된다.
- 시크릿에는 `selfhostDefault`를 줄 수 없다. 코드에 든 비밀값은 비밀이 아니다.
- 새로 만드는 서비스는 `selfhostDefault`를 쓰지 않는다. 셀프호스트의 기본값이 서비스마다 다르면 core 설정 문서를 함께 쓰는 이점이 준다.

## 4. core 공통 변수 (초안)

| 변수 | 필수 | 기본값 | 설명 |
|---|:-:|---|---|
| `DEPLOYMENT_MODE` | | `selfhost` | `selfhost` \| `cloud`. 실행 중에 바뀌지 않음 |
| `PUBLIC_URL` | ✓ | | 외부에서 접속하는 주소. 링크·쿠키·OIDC 콜백·웹훅 `dataschema` 생성에 사용 |
| `HOST`, `PORT` | | `0.0.0.0`, `3000` | |
| `TRUST_PROXY` | | (없음) | 신뢰할 프록시 IP·대역의 쉼표 목록. 실제 클라이언트 IP 판단(감사 로그, rate limit). 모든 주소를 믿는 값(`/0`, `true`, 합쳐서 모든 주소가 되는 목록)과 홉 수는 시작할 때 거절한다. 누구나 `X-Forwarded-For`로 IP를 속일 수 있기 때문이다. `PUBLIC_URL`이 `https`인데 비어 있으면 경고한다. 프록시 뒤의 모든 사람이 한 주소로 보인다 |
| `DATABASE_URL` | ✓ | | PostgreSQL (ADR-0002 「core 패키지의 DB 요구 사항」) |
| `DATABASE_POOL_MAX` | | `10` | |
| `AUTH_SECRET` | ✓ | | 로그인 쿠키 서명용. 32글자 이상. 로그인에 쓰는 값이 아니다. 바꾸면 모두 다시 로그인한다 |
| `SECRET_ENCRYPTION_KEYS` | ✓ | | DB에 저장하는 비밀값 암호화 키 목록(「DB에 저장하는 비밀값」) |
| `SMTP_URL` 또는 `SMTP_HOST`·`SMTP_PORT`·`SMTP_USER`·`SMTP_PASSWORD` | | | 운영 설정으로도 가능 |
| `MAIL_FROM` | | | 발신 주소 |
| `STORAGE_DRIVER` | | `fs` | `fs` \| `s3` |
| `STORAGE_FS_DIR` | | `/data` | |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | `s3`일 때 | | |
| `LOG_LEVEL`, `LOG_FORMAT` | | `info`, `json` | |
| `OTEL_*` | | | OpenTelemetry 표준 변수 그대로 |
| `TELEMETRY_DISABLED` | | `false` | saas-guidelines 「텔레메트리 (결정)」 |
| `AUDIT_RETENTION_DAYS` | | `365` | ADR-0003, 운영 설정 가능 |
| `AUDIT_LOG_IP` | | `true` | ADR-0003, 운영 설정 가능 |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | | `false` | ADR-0003 「고객 웹훅」, 운영 설정 가능 |
| `SIGNUP_MODE` | | `invite` (셀프호스트) / `open` (클라우드) | `open` \| `invite` \| `disabled`, 운영 설정 가능 |
| `AUTH_MAGIC_LINK_ENABLED`, `AUTH_SOCIAL_<공급자>_CLIENT_ID`·`_CLIENT_SECRET` 등 | | | 확장 인증 수단. 필요한 외부 자원이 없으면 자동 비활성 (ADR-0007 「확장 구조」) |
| `PLATFORM_URL`, `PLATFORM_SERVICE_ID`, `PLATFORM_CREDENTIAL` | `cloud`일 때 | | 없으면 시작 실패 |

## 5. 시크릿

- 시크릿 변수는 모두 **`_FILE` 변형**을 지원한다. 예: `AUTH_SECRET_FILE=/run/secrets/auth_secret`. Docker secrets, Kubernetes Secret 볼륨과 맞춘다. 둘 다 있으면 시작 실패.
- 클라우드에서는 Secrets Manager 값을 ECS 태스크 환경 변수로 넣는다(saas-guidelines 「AWS 인프라」의 「원칙」). 앱은 출처를 구분하지 않는다.
- 시크릿은 로그, 오류 메시지, 설정 확인 출력에서 항상 `****`로 가린다. 스키마에서 `secret: true`로 선언한다.

## 6. DB에 저장하는 비밀값

SSO 인증서 개인 키, 웹훅 서명 비밀값, 운영 설정의 SMTP 비밀번호처럼 **원문이 다시 필요한 값**은 DB에 암호화해서 저장한다.

| 값의 종류 | 저장 방식 |
|---|---|
| 원문이 다시 필요 (SSO 개인 키, 웹훅 서명 비밀값, SMTP 비밀번호) | **AES-256-GCM 암호화.** 키는 `SECRET_ENCRYPTION_KEYS` |
| 확인만 하면 됨 (API 토큰, SCIM 토큰, 복구 코드) | **해시만 저장.** 원문은 만들 때 한 번만 보여 줌 |

- `SECRET_ENCRYPTION_KEYS`는 `키ID:키` 목록이다(쉼표 구분). 첫 번째 키로 암호화하고, 복호화는 저장된 키 ID로 찾는다.
- **키 교체:** 새 키를 앞에 추가 → 재시작 → 재암호화 명령 실행 → 옛 키 제거. 인증 앱의 비밀값을 옮기는 명령은 `<서비스> secrets renew`다(ADR-0013 「암호화 키를 바꾸는 법」). 서비스가 스스로 암호화한 값은 서비스의 명령이 옮긴다.
- `AUTH_SECRET`과 분리한다. 세션 비밀 키를 바꿔도 저장된 비밀값은 그대로 읽을 수 있게 하기 위해서다.

## 7. 검증

- core 패키지마다 자기 설정의 **Zod 스키마 조각**을 내보낸다. 서비스는 core 조각과 서비스 고유 조각을 합쳐 하나의 스키마를 만든다.

```ts
export const config = loadConfig({
  core: [coreBase, authConfig, mailConfig, storageConfig, auditConfig],
  service: z.object({
    WIREBOUND_THEME_DIR: z.string().default('/themes').describe('테마 폴더'),
  }),
})
```

- **시작할 때 전체를 검증**하고, 실패하면 **모든 오류를 한 번에** 보여 주고 종료한다. 첫 번째 오류만 보여 주지 않는다. 오류마다 고치는 방법을 함께 쓴다.
  ```
  설정 오류 2건:
    - PUBLIC_URL: 필수입니다. 예) PUBLIC_URL=https://wirebound.example.com
    - S3_BUCKET: STORAGE_DRIVER=s3 이면 필수입니다.
  ```
- 알려진 접두어(`SMTP_`, `S3_`, `AUTH_` 등)로 시작하지만 스키마에 없는 변수는 **오타 경고**를 남긴다. 예: "`SMTP_PASWORD`는 알 수 없는 변수입니다. `SMTP_PASSWORD`를 뜻하셨나요?"
  - `NODE_`로 시작하는 이름은 뺀다. Node와 그 이미지가 쓰는 앞글자(`NODE_VERSION`)라 서비스의 오타와 구별할 수 없다. compose나 CLI만 읽는 이름은 서비스가 `ignore`에 적는다.
- **오류마다 종류(`code`)가 있다:** `required`, `invalid`, `file_conflict`, `file_unreadable`, `renamed`, `cloud_unsupported`. core의 문구는 한국어 하나다. 다른 언어로 보이는 서비스는 `code`와 변수 이름으로 자기 문구를 고른다.
- **시크릿이 틀리면 받은 값도, 검증기가 만든 문구도 보이지 않는다.** 무엇을 고칠지는 스키마에 적는 고정된 글(`rule`)로 알린다. 예: `32자 이상이어야 합니다.` 받은 값이 섞일 수 없는 자리다.
- 조직 기능이 없는 서비스는 `selfhostOnly`로 `DEPLOYMENT_MODE=cloud`를 거절한다. 그대로 뜨면 모든 고객의 데이터가 기본 조직 하나에 모인다.
- **`config check` 명령:** 이미지 안에서 `<서비스> config check`를 실행하면 검증 결과와 최종 설정값(시크릿 가림)을 출력하고 종료한다. 셀프호스트 문제 해결과 CI에서 쓴다.
- **배포 전 검사:** `docker compose up`은 새 컨테이너를 만들며 옛 서버를 먼저 내린다. 설정이 틀려 새 버전이 뜨지 않으면 그때는 이미 멈춘 뒤다. 그래서 옛 서버를 켜 둔 채 새 이미지로 먼저 검사한다.
  - override와 `env_file`까지 **합친 설정**(`docker compose config --format json`)을 본다. 파일 하나만 보면 다른 파일에 남은 옛 이름을 놓친다. `composeEnvironment`가 서비스 하나의 변수를 꺼내고 `checkConfig`가 서버와 같은 규칙으로 본다.
  - 합친 설정에는 시크릿이 있다. 표준 입력으로만 넘기고 파일, 명령 인자, 로그에 남기지 않는다.
  - `_FILE`로 받는 값은 컨테이너 안에만 있어 검증하지 못한다. 건너뛰고 경고로 알린다.
- 앱 코드는 `process.env`를 직접 읽지 않는다. 검증된 `config` 객체만 쓴다. 린트 규칙으로 막는다.

## 8. 프론트엔드 설정

- **빌드할 때 설정값을 넣지 않는다**(`VITE_*` 같은 빌드 시점 환경 변수 금지). 같은 이미지가 어느 도메인, 어느 모드에서든 동작해야 하기 때문이다(셀프호스트).
- 프론트엔드는 시작할 때 서버의 `GET /api/config`(공개 가능한 값만)를 받는다. 예: `publicUrl`, `deploymentMode`, 가입 정책, 활성화된 로그인 방식, 기능 플래그, `saas.enabled`.
- 공개 가능한 항목은 스키마에서 `public: true`로 선언한 것만 내보낸다.

## 9. 문서와 예시 파일 자동 생성

- `.env.example`과 설정 문서(변수 표)는 **스키마에서 생성**한다. 스키마의 `describe()`, 기본값, 필수 여부, `secret` 표시가 그대로 문서가 된다.
- CI에서 생성 결과와 저장소의 파일이 다르면 실패시킨다. 문서와 코드가 어긋나지 않는다.
- core 공통 변수 문서는 core 저장소에서 한 번 생성하고, 서비스 문서는 서비스 고유 변수만 추가로 생성해 core 문서를 링크한다.

## 10. 영향

- core `config` 패키지: 스키마 조각 합치기, `_FILE` 처리, 별칭, 오타 경고, 시크릿 가림, `config check` 명령, 문서·`.env.example` 생성.
- core `crypto`(또는 `config` 안의 모듈): `SECRET_ENCRYPTION_KEYS` 기반 암호화·복호화, 재암호화 명령.
- `instance-admin`: 운영 설정 화면, "환경 변수로 고정됨" 표시.
- 각 서비스: core 도입 시 이름이 바뀐 변수를 `renamed`에, 없어진 변수를 `retired`에 적고, `VITE_*` 빌드 시점 값을 `/api/config`로 옮긴다.
- saas-guidelines 「공통 기능 배치」의 「공개」, 「공통 설계 기준」을 이 문서에 맞게 고쳤다.

## 11. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 이름 규칙 | 표준 이름 그대로, core 공통은 접두어 없이 기능 영역 이름(`AUTH_`, `SMTP_`, `S3_` …), 클라우드 전용 `PLATFORM_`, 서비스 고유는 `<서비스>_`. 이름이 바뀐 변수는 거절. 2026-12-25 개정: core 변수의 이름·필수 여부·기본값을 core만 정하던 것에서, 서비스가 별칭과 셀프호스트 전용 기본값을 `extendFragment`로 더할 수 있는 것으로 바꿨다. 2026-12-26 개정: 기존 이름을 별칭으로 다음 메이저까지 받는 것에서 거절하는 것을 기본으로 바꿨다(별칭은 선택). 2027-01-01 추가: 새 이름 없이 없어진 변수는 `retired`로 경고만 한다 |
| 2 | 설정 출처 | 배포 설정은 환경 변수(+`_FILE`), 운영 설정은 DB + 관리자 화면. 둘 다 있으면 환경 변수 우선. 설정 파일 없음 |
| 3 | DB 비밀값 | 원문 필요한 값은 `SECRET_ENCRYPTION_KEYS`로 AES-256-GCM 암호화(키 교체 지원), 토큰류는 해시만 저장. `AUTH_SECRET`과 분리 |
| 4 | 프론트엔드 설정 | 빌드 시점 주입 금지, `GET /api/config`로 실행 시점에 받음 |
| 5 | 문서 자동 생성 | `.env.example`과 설정 문서를 스키마에서 생성, CI에서 차이 검사 |
| 6 | 배포 전 검사 | 옛 서버를 켜 둔 채 새 이미지로, 합친 compose 설정을 서버와 같은 규칙으로 검사(2026-12-26 추가) |
