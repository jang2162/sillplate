import type { z } from 'zod'
import type { ConfigFragment } from './fragments.ts'
import { env, getEnvMeta } from './meta.ts'

export type FieldExtension = {
  /** 이 변수의 옛 이름. 다음 메이저 전까지 받고 경고를 남긴다. */
  aliases?: string[]
  /**
   * `DEPLOYMENT_MODE`가 `cloud`가 아닐 때만 쓰는 기본값. 환경 변수에 적는 그대로의 글자로 준다(`'8787'`, `'true'`).
   * `cloud`에서는 core의 규칙(필수 여부, 기본값)이 그대로다.
   */
  selfhostDefault?: string
}

/**
 * core 조각의 변수에 서비스의 옛 이름과 셀프호스트 기본값을 더한 새 조각을 돌려준다(ADR-0004 「서비스가 core 변수를 넓히는 법」).
 * 받은 조각은 바꾸지 않는다. 이름, 검증, 설명, 시크릿·공개 여부는 core가 정한 대로다.
 */
export function extendFragment<T extends ConfigFragment>(fragment: T, extensions: Record<string, FieldExtension>): T {
  const fields: Record<string, z.ZodType> = {}
  for (const [key, { aliases = [], selfhostDefault }] of Object.entries(extensions)) {
    const field = fragment.shape[key]
    const meta = field && getEnvMeta(field)
    if (!field || !meta) throw new Error(`설정 조각에 없는 변수입니다: ${key}`)
    if (selfhostDefault !== undefined) {
      if (meta.secret) throw new Error(`시크릿에는 기본값을 둘 수 없습니다: ${key}`)
      if (!field.safeParse(selfhostDefault).success) throw new Error(`기본값이 검증을 통과하지 못합니다: ${key}`)
    }
    // 메타데이터는 스키마 인스턴스에 붙는다. 복제하지 않으면 같은 조각을 쓰는 다른 스키마까지 바뀐다.
    fields[key] = env(field.clone(), {
      ...meta,
      aliases: [...(meta.aliases ?? []), ...aliases],
      ...(selfhostDefault === undefined ? {} : { selfhostDefault }),
    })
  }
  // 필드마다 같은 스키마의 복제라 값의 타입이 그대로다.
  return fragment.extend(fields) as unknown as T
}
