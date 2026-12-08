import { fileURLToPath } from 'node:url'
import type { MigrationSource } from './migrations/files.ts'

/** core 소스 배열의 첫 항목. 이후 core 패키지 소스는 이 뒤에 온다. src/와 dist/ 어디서 불러도 패키지의 migrations/를 가리킨다. */
export const coreDbSource: MigrationSource = {
  name: '@sillplate/db',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
  major: 0,
}
