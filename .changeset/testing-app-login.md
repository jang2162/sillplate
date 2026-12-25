---
'@sillplate/testing': patch
---

`createTestAppLogin(url)`을 더했습니다. 슈퍼유저가 아닌 앱 로그인을 만들어, `withTenant`를 빠뜨린 조직 테이블 쿼리가 시험에서 권한 오류로 드러나게 합니다. `@sillplate/db` 0.2.0 이상의 core 마이그레이션을 적용한 DB에서 부릅니다.
