# 프로젝트 참조 문서

아래 작업을 할 때는 **시작하기 전에** 그 파일을 읽습니다.

| 언제 | 읽을 파일 |
| --- | --- |
| 런타임·프레임워크·라이브러리를 고르거나 바꿀 때, 서비스가 고를 것과 core가 정할 것을 가를 때 | `docs/adr/0001-tech-stack.md` |
| `org_id`가 있는 테이블, RLS, 조직·멤버, 역할과 권한을 다룰 때 | `docs/adr/0002-tenant-and-permission-model.md` |
| 이벤트 이름을 짓거나, 감사 로그·아웃박스·고객 웹훅을 다룰 때 | `docs/adr/0003-events-and-audit-log.md` |
| 환경 변수, 시크릿, DB에 저장하는 설정이나 비밀값을 더하거나 바꿀 때 | `docs/adr/0004-configuration.md` |
| SQL 마이그레이션, 마이그레이션 실행기, DB 역할을 바꿀 때 | `docs/adr/0005-db-migrations.md` |
| HTTP 경로, 오류 `code`, 응답 형식, 페이지네이션을 더하거나 바꿀 때 | `docs/adr/0006-api-and-errors.md` |
| 로그인 수단, 비밀번호, 2차 인증, 최초 관리자, 계정 복구를 다룰 때 | `docs/adr/0007-authentication-methods.md` |
| `packages/`의 구성, 설정 메타데이터, 암호문 형식, DB 모드, 요청 ID, 텔레메트리 시작을 바꿀 때 | `docs/adr/0008-stage0-implementation.md` |
| 릴리스 워크플로, npm 인증, 배포물(`exports`·메타데이터)을 바꿀 때 | `docs/adr/0009-npm-publishing.md` |
| 이미 데이터나 로그인이 있는 서비스가 core를 들이는 길, 기본 조직, 앱 전용 DB 로그인, 덤프 복원과 데이터 가져오기 규칙, 다른 DB에서 옮겨 오는 규칙, 폴더 잠금을 다룰 때 | `docs/adr/0010-adopting-existing-services.md` |
| 과금·요금제, 저장소 구성, 공개와 `platform`의 배치, 인프라, 구현 순서를 정하거나 확인할 때 | `docs/guides/saas-guidelines.md` |
| 패키지의 공개 export·CLI 명령·`templates/`를 바꿀 때(가이드의 코드 조각과 설명도 함께 고친다) | `docs/guides/service-setup.md` |
| core 공통 환경 변수를 더하거나 바꿀 때(`pnpm gen`이 만드는 생성물이라 직접 고치지 않고 설정 스키마를 고친다) | `docs/guides/configuration.md` |
