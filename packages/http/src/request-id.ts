import { v7 } from 'uuid'

const VALID = /^[A-Za-z0-9._-]{1,128}$/

/** 형식이 맞지 않는 값은 반사하지 않고 새로 만든다(로그 주입·헤더 분리 방지, ADR-0008 「요청 ID 규칙」). */
export function resolveRequestId(header: string | undefined): string {
  return header !== undefined && VALID.test(header) ? header : v7()
}
