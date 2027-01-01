# `@sillplate/auth` 첫 판 구현 계획

설계의 정본은 [ADR-0011](../../adr/0011-first-setup-and-sign-in.md)과 [첫 설정 계약](../../guides/setup-contract.md)이다. 이 문서는 만드는 순서와 파일의 몫만 적는다.

## 범위

첫 설정, 비밀번호 로그인, 세션, 복구 링크, 시도 제한, 기본 조직, `setup`과 `admin` 명령, 옛 해시와 옛 쿠키를 받는 자리, 기준 앱, 밖에서 두드리는 시험.

2차 인증, 패스키, 외부 계정, 초대, 공통 토큰 표, 감사 로그, 화면은 하지 않는다. 표와 응답에 자리만 막히지 않게 둔다: `signInPolicy`, 로그인 응답의 `status`, `account.provider_id`.

## 기대는 것

- `better-auth` 1.7.32를 정확히 고정한다. 비밀번호 확인, 세션, 쿠키 서명만 쓴다. 처리기를 열지 않고 서버 안에서 함수로 부른다. 2027-01-01에 공개된 보안 공지는 모두 1.7.16까지의 판에서 고쳐졌다.
- `uuid`(UUIDv7), `kysely`(Better Auth의 연결)는 이미 쓰는 것과 같은 판이다.

## 파일의 몫

| 파일 | 몫 |
|---|---|
| `packages/auth/migrations/0001_auth.sql` | 표 여덟과 `instance`의 한 줄 |
| `src/key.ts` | 키 만들기, 맞추기, 해시, 상수 시간 비교 |
| `src/policy.ts` | 사용자 이름과 비밀번호의 규칙, 이메일에서 사용자 이름 만들기 |
| `src/limits.ts` | 시도 세기, 사설 주소, IPv6 묶기 |
| `src/request.ts` | 프레임워크 중립 요청, 다른 화면과 `http` 판정 |
| `src/engine.ts` | Better Auth 설정, 세션 만들기와 읽기 |
| `src/store.ts` | `core` 표의 질의와 트랜잭션 |
| `src/auth.ts` | 위를 묶은 `createAuth`. 주소마다의 처리 |
| `src/adopt.ts` | 이미 있는 계정 옮기기 |
| `src/cli.ts` | `setup key`, `admin` 명령 |
| `src/fastify.ts`, `src/hono.ts` | 연결 |

함께 바뀌는 패키지: `config`(`retired`, `TRUST_PROXY` 경고), `db`(열린 트랜잭션에서 조직 정하기), `http`(공개 설정을 비동기로, 믿는 프록시 판정, Hono의 core 처리기 표시), `testing`(`/setup-contract`).

## 순서

떨어지는 시험을 먼저 쓴다.

1. `config`, `http`, `db`의 작은 변경
2. 키, 규칙, 시도 제한, 요청 판정(DB 없이)
3. 마이그레이션, 권한, Better Auth의 스키마와 맞는지
4. 첫 설정: 한 번, 만료, 마지막 것만, 동시에 둘, 한도, 원문이 새지 않음, 설정 전 401, 다시 열리지 않음, `cloud`
5. 로그인과 세션: 서명 없는 값 거절, `Authorization` 거절, 다른 화면 거절, 쿠키 속성, 비밀번호 변경
6. 잠금: `TRUST_PROXY`를 빠뜨린 서버에서 주인이 막히는 것을 먼저 시험으로 보이고 기억 쿠키로 푼다
7. 복구 링크
8. 옮기기: 옛 해시 네 꼴, 옛 쿠키, 앞 버전으로 되돌리기, 다시 올리기
9. 명령
10. Fastify와 Hono, 기준 앱, 앱 전용 DB 로그인
11. 밖에서 두드리는 시험, 트레이스와 로그에 키가 없는지
12. 안내, README, 템플릿, 변경 기록

## 배포

새 패키지는 다른 패키지와 한 Version PR에 섞지 않는다(`CONTRIBUTING.md` 「새 패키지를 처음 올릴 때」). 그래서 첫 PR에서는 `packages/auth`를 `private`으로 두고 나머지 패키지의 변경 기록만 넣는다. 나머지가 npm에 오른 뒤 `private`을 떼고 변경 기록을 더하는 PR을 따로 낸다.
