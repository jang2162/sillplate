import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { rolldown } from 'rolldown'
import { expect, it, onTestFinished } from 'vitest'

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
  expect(files).toEqual(['client.ts', 'connect-screen.ts', 'react.ts', 'webauthn.ts'])
  expect(imports).toEqual(['react'])
  expect(code).not.toMatch(/node:|better-auth|\bprocess\./)
})

it('a CLI can bundle the program side without the server', async () => {
  const program = await bundled('connect-program.ts')
  expect(program.files).toEqual(['connect-program.ts'])
  expect(program.imports).toEqual([])
  expect(program.code).not.toMatch(/node:|\bprocess\.|\bBuffer\b/) // 앱의 웹뷰에서도 돈다.
  const node = await bundled('connect-node.ts')
  expect(node.files).toEqual(['connect-node.ts'])
  expect(node.imports).toEqual(['node:child_process', 'node:http'])
})

it('the check above would notice server code', async () => {
  const { files, imports } = await bundled('index.ts')
  expect(files).toContain('engine.ts')
  expect(imports).toEqual(expect.arrayContaining(['better-auth', 'node:crypto']))
})

/** 공개 진입점의 선언 파일에서 시작해 닿는 바깥 패키지의 이름. */
async function declaredImports(entries: string[]): Promise<string[]> {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const out = await mkdtemp(join(tmpdir(), 'auth-types-'))
  onTestFinished(() => rm(out, { recursive: true, force: true }))
  const flags = ['--emitDeclarationOnly', '--noCheck', '--composite', 'false', '--incremental', 'false', '--outDir', out]
  await promisify(execFile)('pnpm', ['exec', 'tsc', '-p', root, ...flags], { cwd: root })
  const seen = new Set<string>()
  const packages = new Set<string>()
  const visit = async (file: string): Promise<void> => {
    if (seen.has(file)) return
    seen.add(file)
    const text = await readFile(join(out, file), 'utf8')
    for (const [, id = ''] of text.matchAll(/(?:from |import\()["']([^"']+)["']/g)) {
      if (id.startsWith('./')) await visit(id.slice(2).replace(/\.ts$/, '.d.ts'))
      else packages.add(id)
    }
  }
  for (const entry of entries) await visit(entry)
  return [...packages].sort()
}

it('the public types do not reach Better Auth', async () => {
  // 그쪽의 선언 파일은 bun:sqlite를 찾는다. skipLibCheck를 켜지 않은 서비스의 타입 검사가 떨어진다.
  const packages = await declaredImports([
    'index.d.ts',
    'config.d.ts',
    'fastify.d.ts',
    'hono.d.ts',
    'react.d.ts',
    'connect-program.d.ts',
    'connect-node.d.ts',
  ])
  expect(packages).toContain('pg')
  expect(packages.filter((name) => name.includes('better') || name.includes('webauthn'))).toEqual([])
  // 선언 파일을 모두 만든다. 바쁜 컴퓨터에서는 기본 제한(5초)을 넘긴다.
}, 60_000)
