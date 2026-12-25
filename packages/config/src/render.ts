import { ConfigError } from './errors.ts'
import type { ConfigFragment } from './fragments.ts'
import type { checkConfig } from './load.ts'
import { getEnvMeta } from './meta.ts'
import { redactValues } from './redact.ts'

type FieldInfo = {
  key: string
  description: string
  required: boolean
  secret: boolean
  publicKey?: string
  /** 기본값이 있을 때만. 예시와 섞지 않는다. */
  defaultValue?: string
  example?: string
  /** 셀프호스트에서만 기본값이 다를 때, `cloud`에서는 어떤지. */
  cloudNote?: string
}

function fields(schema: ConfigFragment): FieldInfo[] {
  return Object.entries(schema.shape).map(([key, field]) => {
    const meta = getEnvMeta(field)
    const def = (field as { def: { type: string; defaultValue?: unknown } }).def
    const coreDefault = def.type === 'default' && def.defaultValue !== undefined ? String(def.defaultValue) : undefined
    // undefined를 받아들이면(기본값·optional) 필수가 아니다.
    const required = !field.safeParse(undefined).success
    const selfhostDefault = meta?.selfhostDefault
    return {
      key,
      description: meta?.description ?? '',
      required: required && selfhostDefault === undefined,
      secret: meta?.secret === true,
      publicKey: meta?.public,
      defaultValue: selfhostDefault ?? coreDefault,
      example: meta?.example,
      cloudNote:
        selfhostDefault === undefined ? undefined : required ? 'cloud: 필수' : `cloud: ${coreDefault === undefined ? '없음' : coreDefault}`,
    }
  })
}

/** `meta.public`이 있는 필드만 그 키로 내보낸다(`GET /api/config`). */
export function publicConfig(values: Record<string, unknown>, schema: ConfigFragment): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields(schema)) {
    if (f.publicKey !== undefined && f.key in values) out[f.publicKey] = values[f.key]
  }
  return out
}

export function renderEnvExample(schema: ConfigFragment): string {
  const lines: string[] = []
  for (const f of fields(schema)) {
    lines.push(`# ${f.description}`)
    if (f.required) lines.push('# (필수)')
    if (f.cloudNote) lines.push(`# (${f.cloudNote})`)
    if (f.secret) lines.push(`# (시크릿, ${f.key}_FILE로도 줄 수 있음)`)
    if (f.defaultValue !== undefined) {
      lines.push(`${f.key}=${f.defaultValue}`)
    } else if (f.required) {
      lines.push(`${f.key}=${f.example ?? ''}`)
    } else {
      // 선택 항목의 예시를 값으로 쓰면 .env로 복사했을 때 그 기능이 켜진다. 주석으로만 보여 준다.
      if (f.example !== undefined) lines.push(`# 예) ${f.key}=${f.example}`)
      lines.push(`${f.key}=`)
    }
  }
  return `${lines.join('\n')}\n`
}

/** 표 셀에서 `|`와 줄바꿈이 표를 깨지 않게 한다. */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

export function renderConfigDocs(schema: ConfigFragment, title: string): string {
  const rows = fields(schema).map((f) => {
    // 예시는 기본값이 아니므로 기본값 칸에 쓰지 않는다.
    const def = (f.defaultValue === undefined ? '-' : `\`${cell(f.defaultValue)}\``) + (f.cloudNote ? ` (${cell(f.cloudNote)})` : '')
    return `| \`${f.key}\` | ${f.required ? '예' : '아니오'} | ${def} | ${f.secret ? '예' : '아니오'} | ${f.publicKey ? `\`${f.publicKey}\`` : '아니오'} | ${cell(f.description)} |`
  })
  return [`# ${title}`, '', '| 변수 | 필수 | 기본값 | 시크릿 | 공개 | 설명 |', '| --- | --- | --- | --- | --- | --- |', ...rows, ''].join(
    '\n',
  )
}

export function formatConfigCheck(result: ReturnType<typeof checkConfig>, schema: ConfigFragment): { text: string; exitCode: 0 | 1 } {
  const warnings = result.warnings.map((w) => `경고: ${w}\n`).join('')
  if (!result.ok) return { text: `${new ConfigError(result.issues).message}\n${warnings}`, exitCode: 1 }
  const redacted = redactValues(result.values, schema)
  const lines = Object.entries(redacted)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${String(v)}`)
  return { text: `설정 정상\n${warnings}${lines.join('\n')}\n`, exitCode: 0 }
}
