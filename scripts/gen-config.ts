// 설정 스키마에서 `.env.example`과 core 설정 문서를 만든다(ADR-0004 「문서와 예시 파일 자동 생성」). 손으로 고치지 말고 스키마의 description을 고친 뒤 `pnpm gen`.
// `@sillplate/source` 조건으로 빌드 없이 소스를 읽는다: node --conditions=@sillplate/source scripts/gen-config.ts
import { writeFileSync } from 'node:fs'
import { mergeFragments, renderConfigDocs, renderEnvExample } from '@sillplate/config'
import { coreFragments, schema } from '../examples/reference-app/src/config.ts'

const root = new URL('../', import.meta.url)
const targets: Array<[string, string]> = [
  ['examples/reference-app/.env.example', renderEnvExample(schema)],
  ['docs/guides/configuration.md', renderConfigDocs(mergeFragments(coreFragments), 'core 공통 설정')],
]
for (const [path, content] of targets) {
  writeFileSync(new URL(path, root), content)
  console.log(`썼음: ${path}`)
}
