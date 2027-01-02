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
| 로그인 수단, 비밀번호의 규칙, 2차 인증과 패스키를 다룰 때 | `docs/adr/0007-authentication-methods.md` |
| `packages/`의 구성, 설정 메타데이터, 암호문 형식, DB 모드, 요청 ID, 텔레메트리 시작을 바꿀 때 | `docs/adr/0008-stage0-implementation.md` |
| 릴리스 워크플로, npm 인증, 배포물(`exports`·메타데이터)을 바꿀 때 | `docs/adr/0009-npm-publishing.md` |
| 이미 데이터나 로그인이 있는 서비스가 core를 들이는 길, 기본 조직, 앱 전용 DB 로그인, 덤프 복원과 데이터 가져오기 규칙, 다른 DB에서 옮겨 오는 규칙, 폴더 잠금을 다룰 때 | `docs/adr/0010-adopting-existing-services.md` |
| 첫 설정, 로그인과 세션, 시도 제한, 계정 복구, `setup`·`admin` 명령, 관리자 토큰을 쓰던 서버 옮기기, Better Auth의 판을 다룰 때 | `docs/adr/0011-first-setup-and-sign-in.md` |
| 2단계 인증, 인증 앱, 복구 코드, 패스키, 세션을 만드는 길, 보안 설정의 본인 확인을 다룰 때 | `docs/adr/0012-second-factor-and-passkeys.md` |
| WebSocket의 로그인 확인, 끊긴 세션 알리기, 오래 걸리는 저장과 로그인 표를 잠그는 차례, 비활성 계정 막기, 초대로 가입, 서비스의 표에 계정 넣기, 암호화 키 교체를 다룰 때 | `docs/adr/0013-service-and-sign-in.md` |
| 패스키를 쓸 수 없는 앱(데스크톱 앱의 웹뷰)을 브라우저에서 로그인시키는 길, 앱의 링크와 숫자를 다룰 때 | `docs/adr/0014-app-sign-in.md` |
| CLI나 앱이 브라우저의 승인을 받아 토큰을 얻는 길, 비밀번호만 보내는 옛 길을 다룰 때 | `docs/adr/0015-connecting-programs.md` |
| 첫 설정·로그인·복구·2단계 인증의 주소, 응답, 로그의 글, 한도를 바꾸거나 다른 언어의 서버를 맞출 때 | `docs/guides/setup-contract.md` |
| 과금·요금제, 저장소 구성, 공개와 `platform`의 배치, 인프라, 구현 순서를 정하거나 확인할 때 | `docs/guides/saas-guidelines.md` |
| 패키지의 공개 export·CLI 명령·`templates/`를 바꿀 때(가이드의 코드 조각과 설명도 함께 고친다) | `docs/guides/service-setup.md` |
| core 공통 환경 변수를 더하거나 바꿀 때(`pnpm gen`이 만드는 생성물이라 직접 고치지 않고 설정 스키마를 고친다) | `docs/guides/configuration.md` |
