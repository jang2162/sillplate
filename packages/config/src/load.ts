import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { ConfigError, type ConfigIssue } from './errors.ts'
import type { ConfigFragment } from './fragments.ts'
import { getEnvMeta, SAFE_MESSAGE } from './meta.ts'
import { suggestKey } from './suggest.ts'

export type LoadOptions<S extends ConfigFragment = ConfigFragment> = {
  core: ConfigFragment[]
  service?: S
  env?: Record<string, string | undefined>
  readFile?: (path: string) => string
  onWarning?: (message: string) => void
}

export type Values<S extends ConfigFragment = ConfigFragment> = z.output<S> & Record<string, unknown>

export type CheckResult<S extends ConfigFragment = ConfigFragment> =
  | { ok: true; values: Values<S>; warnings: string[] }
  | { ok: false; issues: ConfigIssue[]; warnings: string[] }

export function mergeFragments(core: ConfigFragment[], service?: ConfigFragment): ConfigFragment {
  const shape: Record<string, z.ZodType> = {}
  for (const fragment of service ? [...core, service] : core) {
    for (const [key, field] of Object.entries(fragment.shape)) {
      if (key in shape) throw new Error(`설정 키 중복: ${key}`)
      shape[key] = field
    }
  }
  return z.object(shape)
}

/** 빈 문자열은 값이 없는 것으로 본다(Compose에서 `KEY=`가 흔하다). */
function present(v: string | undefined): string | undefined {
  return v === undefined || v === '' ? undefined : v
}

export function checkConfig<S extends ConfigFragment = ConfigFragment>(opts: LoadOptions<S>): CheckResult<S> {
  const source = opts.env ?? process.env
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'))
  const merged = mergeFragments(opts.core, opts.service)
  const issues: ConfigIssue[] = []
  const warnings: string[] = []
  const input: Record<string, string> = {}
  const failedKeys = new Set<string>()
  const known = new Set<string>()
  // 옛 이름(alias)은 아는 이름이지만 제안 대상은 아니다.
  const suggestable: string[] = []
  const fail = (key: string, message: string, schemaKey = key) => {
    issues.push({ key, message })
    failedKeys.add(schemaKey)
  }

  for (const [key, field] of Object.entries(merged.shape)) {
    const meta = getEnvMeta(field)
    known.add(key)
    suggestable.push(key)
    for (const alias of meta?.aliases ?? []) known.add(alias)

    let value = present(source[key])
    if (meta?.secret) {
      const fileKey = `${key}_FILE`
      known.add(fileKey)
      suggestable.push(fileKey)
      const path = present(source[fileKey])
      if (path !== undefined) {
        if (value !== undefined) {
          fail(key, `${key}와 ${fileKey}을 함께 줄 수 없습니다.`)
          continue
        }
        try {
          // 끝의 줄바꿈 하나만 뗀다. 시크릿 끝의 공백은 값의 일부일 수 있다.
          // 내용이 비었으면 값이 없는 것으로 본다(빈 파일을 마운트한 경우).
          value = present(readFile(path).replace(/\r?\n$/, ''))
        } catch {
          fail(fileKey, `파일을 읽을 수 없습니다(${path}).`, key)
          continue
        }
      }
    }

    for (const alias of meta?.aliases ?? []) {
      const old = present(source[alias])
      if (old === undefined) continue
      if (value === undefined) {
        value = old
        warnings.push(`${alias}은(는) ${key}(으)로 바뀌었습니다. 다음 메이저 버전에서 옛 이름은 받지 않습니다.`)
      } else {
        warnings.push(`${alias}은(는) 무시됩니다. ${key}이(가) 우선합니다.`)
      }
    }

    if (value !== undefined) input[key] = value
  }

  // DEPLOYMENT_MODE가 틀린 값이면 어차피 실패하므로 cloud인지만 본다.
  if (input.DEPLOYMENT_MODE !== 'cloud') {
    for (const [key, field] of Object.entries(merged.shape)) {
      const fallback = getEnvMeta(field)?.selfhostDefault
      if (fallback !== undefined && !(key in input)) input[key] = fallback
    }
  }

  // 오타 경고: 첫 `_` 앞 조각이 같은 접두어로 시작하는데 아는 이름이 아닌 변수.
  const prefixes = new Set<string>()
  for (const key of Object.keys(merged.shape)) {
    const i = key.indexOf('_')
    if (i > 0) prefixes.add(key.slice(0, i + 1))
  }
  for (const name of Object.keys(source)) {
    if (known.has(name) || present(source[name]) === undefined) continue
    if (![...prefixes].some((p) => name.startsWith(p))) continue
    const hint = suggestKey(name, suggestable)
    warnings.push(`${name}은(는) 알 수 없는 변수입니다.${hint ? ` ${hint}을(를) 뜻하셨나요?` : ''}`)
  }

  const parsed = merged.safeParse(input)
  if (!parsed.success) {
    for (const iss of parsed.error.issues) {
      const key = String(iss.path[0] ?? '')
      if (failedKeys.has(key)) continue
      const meta = getEnvMeta(merged.shape[key] as z.ZodType)
      if (input[key] === undefined && iss.code === 'invalid_type') {
        issues.push({ key, message: `필수입니다.${meta?.example ? ` 예) ${key}=${meta.example}` : ''}` })
      } else if (meta?.secret && !(iss.code === 'custom' && iss.params?.[SAFE_MESSAGE] === true)) {
        // Zod 기본 메시지가 받은 값을 담을 수 있으므로 시크릿은 메시지를 쓰지 않는다.
        // 우리가 직접 만든 검증 메시지(SAFE_MESSAGE 표시)만 예외다.
        issues.push({ key, message: '값 형식이 올바르지 않습니다. 보안상 받은 값은 표시하지 않습니다.' })
      } else {
        issues.push({ key, message: iss.message })
      }
    }
  }

  if (issues.length > 0 || !parsed.success) return { ok: false, issues, warnings }
  // 병합 스키마는 런타임에 만들어 정적 타입이 없으므로 서비스 조각의 출력 타입으로 단언한다.
  return { ok: true, values: parsed.data as Values<S>, warnings }
}

export function loadConfig<S extends ConfigFragment = ConfigFragment>(opts: LoadOptions<S>): Values<S> {
  const result = checkConfig(opts)
  const warn = opts.onWarning ?? ((m: string) => process.stderr.write(`경고: ${m}\n`))
  for (const w of result.warnings) warn(w)
  if (!result.ok) throw new ConfigError(result.issues)
  return result.values
}
