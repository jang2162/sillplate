import { z } from 'zod'

export type EnvMeta = {
  /** 한국어 한 줄. `.env.example`과 문서에 그대로 나간다. */
  description: string
  secret?: boolean
  /** `/api/config`로 내보낼 camelCase 키. */
  public?: string
  example?: string
  /**
   * 값이 틀렸을 때 검증 메시지 대신 그대로 보여 줄 고정된 글(`32자 이상이어야 합니다.`).
   * 받은 값이 섞일 수 없어 시크릿에도 보인다.
   */
  rule?: string
  /** 옛 이름. 다음 메이저 전까지 받는다. */
  aliases?: string[]
  /** `cloud`가 아닐 때의 기본값(환경 변수에 적는 글자 그대로). 직접 쓰지 않고 `extendFragment`로 준다. */
  selfhostDefault?: string
}

export const configRegistry = z.registry<EnvMeta>()

/**
 * 메타데이터를 스키마에 붙인다. 레지스트리는 인스턴스를 키로 쓰므로
 * `.default()`·`.optional()`을 다 붙인 마지막에 감싸야 한다.
 */
export function env<T extends z.ZodType>(schema: T, meta: EnvMeta): T {
  // 제네릭 T에서는 `schema.register`의 조건부 인자 타입이 풀리지 않아 `add`를 쓴다(같은 효과).
  configRegistry.add(schema, meta)
  return schema
}

export function getEnvMeta(schema: z.ZodType): EnvMeta | undefined {
  return configRegistry.get(schema)
}

/** 시크릿 필드에서도 메시지를 보여 줘도 되는 사용자 정의 검증 이슈의 `params` 표식. 받은 값이 메시지에 없다는 약속이다. */
export const SAFE_MESSAGE = 'sillplateSafeMessage'
