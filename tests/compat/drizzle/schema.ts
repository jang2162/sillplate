import { pgTable, text, uuid } from 'drizzle-orm/pg-core'

// 서비스 소유 테이블의 대역. public 스키마에만 생긴다.
export const document = pgTable('document', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
})
