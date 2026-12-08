import { defineConfig } from 'drizzle-kit'

// 이 파일은 CLI 설정이라 환경 변수로 접속 정보를 받는다(앱 코드가 아니다).
// COMPAT_UNFILTERED=1은 "필터가 없으면 core를 어떻게 하려 드는지" 관찰하는 용도뿐이다.
const unfiltered = process.env.COMPAT_UNFILTERED === '1'

export default defineConfig({
  dialect: 'postgresql',
  schema: './drizzle/schema.ts',
  dbCredentials: { url: process.env.COMPAT_DATABASE_URL ?? '' },
  ...(unfiltered ? {} : { schemaFilter: ['public'] }),
})
