import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const root = new URL('../../../packages/', import.meta.url)

// npm은 README와 LICENSE만 저절로 넣는다. 올리기 전에 읽으라고 한 CHANGELOG는 적어야 들어간다.
it.each(readdirSync(root).filter((name) => existsSync(new URL(`${name}/package.json`, root))))('%s ships its CHANGELOG', (name) => {
  const { files } = JSON.parse(readFileSync(new URL(`${name}/package.json`, root), 'utf8')) as { files: string[] }
  expect(files).toContain('CHANGELOG.md')
})
