---
'@sillplate/db': minor
---

이미 데이터가 있는 서비스가 core를 들일 때 쓰는 권한 도우미를 더하고, 앞 버전의 앱이 새 스키마에서 계속 뜨게 합니다.

**깨지는 변경**

- 새 마이그레이션 `0002_service_adoption.sql`이 있습니다. 적용한 DB에서는 **0.1.x로 만든 앱이 뜨지 않고, 떠 있던 앱의 `/ready`도 503이 됩니다.** 0.1.x는 모르는 마이그레이션을 거부하기 때문입니다. 0.2.0부터는 이 문제가 없습니다.
- `ServiceMigrator`의 `pending`이 필수입니다. 전에는 빼면 남은 것을 0건으로 세어, 서비스 마이그레이션을 적용하지 않은 채 앱이 떴습니다.
- `MigrationStatus`에 `ahead`가 생겼습니다. 이 타입의 값을 직접 만드는 코드(시험의 가짜 객체 등)만 고치면 됩니다.

**더한 것**

- 앱 시작(`assertMigrationsApplied`)과 `/ready`(`dbReadiness`)가 더 새로운 버전이 적용한 core 마이그레이션을 받아들입니다. `getMigrationStatus().ahead`에 그 목록이 있습니다. `runMigrations`는 전처럼 거부합니다. 메이저는 바로 다음 것까지만 받아들입니다.
- `core.grant_tenant_access(regclass)`: RLS를 켜기 전에 `app_user`·`app_system`에 테이블 권한만 줍니다. 격리하지는 않습니다.
- `core.grant_app_login(regrole)`: 슈퍼유저가 아닌 로그인으로 앱을 띄울 때 필요한 권한을 줍니다.
- `createDb(cfg, { connectionTimeoutMs, queryTimeoutMs })`: 연결과 질의의 시간 제한입니다. 기본은 전처럼 제한이 없습니다. `queryTimeoutMs`를 준 풀은 `runMigrations`에 쓸 수 없습니다.
- 한 서버의 여러 DB가 동시에 처음 `migrate`를 실행해도 역할 만들기가 부딪치지 않습니다.

**0.1.x에서 올리기**

1. `pnpm up --latest "@sillplate/*"`로 모든 패키지를 함께 올리고, `ServiceMigrator`에 `pending`이 없으면 더하세요.
2. 이번 한 번은 롤링 배포를 하지 말고 앱을 멈춘 뒤 `<서비스> migrate`를 실행하고 새 버전을 띄우세요.
3. 0.1.x로 되돌리려면 적용 전의 백업을 복원해야 합니다. 배포 전에 백업하세요.
