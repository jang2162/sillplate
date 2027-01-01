import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { expect, it } from 'vitest'

/** 화면의 묶음에 든 파일과, 묶음 밖에서 가져오는 이름. */
async function bundled(source: string): Promise<{ files: string[]; imports: string[]; code: string }> {
  const entry = fileURLToPath(new URL(`../src/${source}`, import.meta.url))
  const build = await rolldown({
    input: entry,
    platform: 'browser',
    resolve: { conditionNames: ['@sillplate/source', 'import'] },
    // 패키지를 모두 밖에 둔다. 서버의 것을 하나라도 부르면 이름이 드러난다.
    external: (id) => !id.startsWith('.') && !id.startsWith('/'),
    logLevel: 'silent',
  })
  const { output } = await build.generate({ format: 'esm' })
  await build.close()
  const chunks = output.filter((o) => o.type === 'chunk')
  return {
    files: chunks.flatMap((c) => c.moduleIds.map((id) => id.split('/').at(-1)!)).sort(),
    imports: [...new Set(chunks.flatMap((c) => [...c.imports, ...c.dynamicImports]))].sort(),
    code: chunks.map((c) => c.code).join('\n'),
  }
}

it('the screens carry no server code and need nothing but React', async () => {
  const { files, imports, code } = await bundled('react.ts')
  expect(files).toEqual(['client.ts', 'react.ts'])
  expect(imports).toEqual(['react'])
  expect(code).not.toMatch(/node:|better-auth|\bprocess\./)
})

it('the check above would notice server code', async () => {
  const { files, imports } = await bundled('index.ts')
  expect(files).toContain('engine.ts')
  expect(imports).toEqual(expect.arrayContaining(['better-auth', 'node:crypto']))
})
