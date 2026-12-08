import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MigrationError } from '../errors.ts'

export type MigrationSource = {
  /** `core.schema_migrations.package` 값. 예: `@sillplate/db`. */
  name: string
  /** `NNNN_<설명>.sql` 파일이 있는 디렉터리의 절대 경로. */
  dir: string
  major: number
  /** 다음 메이저로 넘어올 때, 이 버전 이하 파일은 이미 반영된 것으로 보고 기록만 남긴다. */
  baseline?: number
  /** 이 메이저가 이어받을 수 있는 이전 메이저의 최소 상태. */
  requires?: { major: number; version: number }
}

export type MigrationFile = {
  version: number
  name: string
  checksum: string
  sql: string
  transactional: boolean
}

export const NO_TRANSACTION_HEADER = '-- sillplate:no-transaction'

const FILE_NAME = /^(\d{4})_[^/\\]+\.sql$/

export async function readMigrationFiles(source: MigrationSource): Promise<MigrationFile[]> {
  const entries = await readdir(source.dir).catch((e: unknown) => {
    throw new MigrationError(`${source.name}: 마이그레이션 디렉터리를 읽을 수 없습니다: ${source.dir}`, { cause: e })
  })
  const files: MigrationFile[] = []
  for (const name of entries.sort()) {
    const match = FILE_NAME.exec(name)
    if (!match) {
      throw new MigrationError(`${source.name}: 마이그레이션 파일 이름이 NNNN_<설명>.sql 형식이 아닙니다: ${name}`)
    }
    const bytes = await readFile(join(source.dir, name))
    const sql = bytes.toString('utf8')
    files.push({
      version: Number(match[1]),
      name,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      sql,
      transactional: sql.split('\n', 1)[0]?.trimEnd() !== NO_TRANSACTION_HEADER,
    })
  }
  // 번호가 비거나 겹치면(0000 포함) 실행 순서를 믿을 수 없다.
  files.forEach((file, i) => {
    if (file.version !== i + 1) {
      throw new MigrationError(
        `${source.name}: 마이그레이션 번호는 1부터 빠짐없이 이어져야 합니다. ${String(i + 1).padStart(4, '0')}번이 와야 하는데 ${file.name}입니다.`,
      )
    }
  })
  return files
}
