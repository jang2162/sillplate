import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { ConfigError, type ConfigIssue, type ConfigIssueCode } from './errors.ts'
import type { ConfigFragment } from './fragments.ts'
import { getEnvMeta, SAFE_MESSAGE } from './meta.ts'
import { suggestKey } from './suggest.ts'

export type LoadOptions<S extends ConfigFragment = ConfigFragment> = {
  core: ConfigFragment[]
  service?: S
  env?: Record<string, string | undefined>
  readFile?: (path: string) => string
  onWarning?: (message: string) => void
  /**
   * 이름이 바뀐 변수(옛 이름 → 새 이름). 옛 이름에 값이 있으면 오류다. 새 이름에 같은 값이 있을 때만 경고로 넘어간다.
   * 새 이름이 시크릿이면 옛 이름의 `_FILE`도 함께 본다.
   */
  renamed?: Record<string, string>
  /**
   * 새 이름 없이 없어진 변수(이름 → 대신 할 일을 적은 문장). 값이 있어도 뜨고 경고만 한다(ADR-0004 「없어진 이름은 경고만 한다」).
   * `_FILE`도 함께 본다. 경고에는 값을 쓰지 않는다.
   */
  retired?: Record<string, string>
  /** 알 수 없는 변수로 경고하지 않을 이름. compose나 CLI만 읽는 변수에 쓴다. */
  ignore?: string[]
  /** 조직 기능이 없는 앱. `DEPLOYMENT_MODE=cloud`를 거절한다. */
  selfhostOnly?: boolean
  /** 값을 읽을 수 없어 검증하지 않을 변수(`composeEnvironment`의 `unread`). 결과의 `values`에서 빠지고 경고로 알린다. */
  skip?: string[]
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

/** 새 이름이 스키마에 있는지 확인하고, 시크릿이면 `_FILE` 짝을 더한다. */
function renamedPairs(schema: ConfigFragment, renamed: Record<string, string>): [string, string][] {
  return Object.entries(renamed).flatMap(([oldKey, newKey]): [string, string][] => {
    if (oldKey in schema.shape) throw new Error(`renamed의 옛 이름이 아직 스키마에 있습니다: ${oldKey}`)
    const field = schema.shape[newKey]
    if (field) {
      const pair: [string, string] = [oldKey, newKey]
      return getEnvMeta(field)?.secret ? [pair, [`${oldKey}_FILE`, `${newKey}_FILE`]] : [pair]
    }
    const base = newKey.endsWith('_FILE') ? schema.shape[newKey.slice(0, -5)] : undefined
    if (base && getEnvMeta(base)?.secret) return [[oldKey, newKey]]
    throw new Error(`renamed의 새 이름이 스키마에 없습니다: ${newKey}`)
  })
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
  const skipped: string[] = []
  for (const name of opts.ignore ?? []) known.add(name)
  const fail = (code: ConfigIssueCode, key: string, message: string, schemaKey = key) => {
    issues.push({ key, message, code })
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
          fail('file_conflict', key, `${key}와 ${fileKey}을 함께 줄 수 없습니다.`)
          continue
        }
        if (opts.skip?.includes(key)) {
          skipped.push(key)
          continue
        }
        try {
          // 끝의 줄바꿈 하나만 뗀다. 시크릿 끝의 공백은 값의 일부일 수 있다.
          // 내용이 비었으면 값이 없는 것으로 본다(빈 파일을 마운트한 경우).
          value = present(readFile(path).replace(/\r?\n$/, ''))
        } catch {
          fail('file_unreadable', fileKey, `파일을 읽을 수 없습니다(${path}).`, key)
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
    else if (opts.skip?.includes(key)) skipped.push(key)
  }
  for (const key of skipped) warnings.push(`${key}은(는) 여기서 읽을 수 없어 검증하지 않았습니다.`)

  for (const [oldKey, newKey] of renamedPairs(merged, opts.renamed ?? {})) {
    known.add(oldKey)
    const old = present(source[oldKey])
    if (old === undefined) continue
    if (old === (input[newKey] ?? present(source[newKey]))) {
      warnings.push(`${oldKey}은(는) 더 이상 쓰지 않습니다. ${newKey}에 같은 값이 있으니 ${oldKey}을(를) 지우세요.`)
      continue
    }
    issues.push({ key: oldKey, code: 'renamed', message: `이름이 ${newKey}(으)로 바뀌었습니다. 이름을 바꾸고 다시 시작하세요.` })
    // 새 이름이 비어서 나는 「필수입니다」는 같은 일을 두 번 시키는 말이다.
    const schemaKey = newKey in merged.shape ? newKey : newKey.replace(/_FILE$/, '')
    if (!(schemaKey in input)) failedKeys.add(schemaKey)
  }

  for (const [name, instead] of Object.entries(opts.retired ?? {})) {
    if (name in merged.shape) throw new Error(`retired의 이름이 아직 스키마에 있습니다: ${name}`)
    for (const key of [name, `${name}_FILE`]) {
      known.add(key)
      // 스키마에 없어 시크릿인지 알 수 없다. 이름만 쓴다.
      if (present(source[key]) !== undefined) warnings.push(`${key}은(는) 더 이상 쓰지 않습니다. ${instead}`)
    }
  }

  // DEPLOYMENT_MODE를 뺀 조각만 검증하는 명령에서도 막는다.
  const cloudRejected = opts.selfhostOnly === true && (input.DEPLOYMENT_MODE ?? source.DEPLOYMENT_MODE) === 'cloud'
  if (cloudRejected) {
    fail('cloud_unsupported', 'DEPLOYMENT_MODE', '이 버전은 cloud를 지원하지 않습니다. selfhost로 설정하세요.')
  }

  // DEPLOYMENT_MODE가 틀린 값이면 어차피 실패하므로 cloud인지만 본다.
  // 거절한 cloud에서 cloud의 필수 변수까지 요구하지 않는다.
  if (cloudRejected || input.DEPLOYMENT_MODE !== 'cloud') {
    for (const [key, field] of Object.entries(merged.shape)) {
      const fallback = getEnvMeta(field)?.selfhostDefault
      if (fallback !== undefined && !(key in input)) input[key] = fallback
    }
  }

  // 이 서버들은 스스로 TLS를 받지 않는다. 공개 주소가 https면 앞에 프록시가 있다. 기본값을 채운 뒤에 본다. 서비스가 정한 것도 믿는 프록시다.
  const behindProxy = input.PUBLIC_URL?.startsWith('https:') && 'TRUST_PROXY' in merged.shape
  if (behindProxy && !('TRUST_PROXY' in input) && !skipped.includes('TRUST_PROXY')) {
    warnings.push(
      'PUBLIC_URL이 https인데 TRUST_PROXY가 없습니다. 모든 사람이 프록시의 주소 하나로 보여 시도 제한과 기록이 사람을 가르지 못합니다. 프록시의 주소나 대역을 적으세요. 예) TRUST_PROXY=172.16.0.0/12',
    )
  }

  // 오타 경고: 첫 `_` 앞 조각이 같은 접두어로 시작하는데 아는 이름이 아닌 변수.
  const prefixes = new Set<string>()
  for (const key of Object.keys(merged.shape)) {
    const i = key.indexOf('_')
    if (i > 0) prefixes.add(key.slice(0, i + 1))
  }
  for (const name of Object.keys(source)) {
    // `NODE_`는 Node와 그 이미지가 쓰는 앞글자(`NODE_VERSION`)라 서비스의 오타와 구별할 수 없다.
    if (known.has(name) || name.startsWith('NODE_') || present(source[name]) === undefined) continue
    if (![...prefixes].some((p) => name.startsWith(p))) continue
    const hint = suggestKey(name, suggestable)
    warnings.push(`${name}은(는) 알 수 없는 변수입니다.${hint ? ` ${hint}을(를) 뜻하셨나요?` : ''}`)
  }

  const schema = z.object(Object.fromEntries(Object.entries(merged.shape).filter(([key]) => !skipped.includes(key))))
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    for (const iss of parsed.error.issues) {
      const key = String(iss.path[0] ?? '')
      if (failedKeys.has(key)) continue
      const meta = getEnvMeta(merged.shape[key] as z.ZodType)
      if (input[key] === undefined && iss.code === 'invalid_type') {
        issues.push({ key, code: 'required', message: `필수입니다.${meta?.example ? ` 예) ${key}=${meta.example}` : ''}` })
      } else if (meta?.rule !== undefined) {
        failedKeys.add(key) // 검증이 여럿 실패해도 같은 글은 한 번만
        issues.push({ key, code: 'invalid', message: meta.rule })
      } else if (meta?.secret && !(iss.code === 'custom' && iss.params?.[SAFE_MESSAGE] === true)) {
        // Zod 기본 메시지가 받은 값을 담을 수 있으므로 시크릿은 메시지를 쓰지 않는다.
        // 우리가 직접 만든 검증 메시지(SAFE_MESSAGE 표시)만 예외다.
        issues.push({ key, code: 'invalid', message: '값 형식이 올바르지 않습니다. 보안상 받은 값은 표시하지 않습니다.' })
      } else {
        issues.push({ key, code: 'invalid', message: iss.message })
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
