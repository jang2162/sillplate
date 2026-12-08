import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** 메시지에는 키·평문·토큰 원문을 절대 넣지 않는다. */
export class SecretBoxError extends Error {
  override name = 'SecretBoxError'
}

export type Keyring = { primaryId: string; keys: Map<string, Buffer> }

export interface SecretBox {
  encrypt(plaintext: string, aad?: string): string
  decrypt(token: string, aad?: string): string
  /**
   * 토큰의 keyId가 주 키가 아니면 true(링에 없는 keyId 포함). 형식이 틀리면 SecretBoxError.
   * 알 수 없는 keyId는 복호화할 수 없으므로 true라도 재암호화 대상은 `decrypt`가 성공한 값으로 한정해야 한다.
   */
  needsRotation(token: string): boolean
}

const VERSION = 'sb1'
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/
const IV_LEN = 12
const TAG_LEN = 16
const KEY_LEN = 32

/** Buffer.from(_, 'base64')는 쓰레기를 조용히 건너뛰므로, 다시 인코딩해서 같은지 확인한다. */
function decodeKey(text: string): Buffer | undefined {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return undefined
  const buf = Buffer.from(text, 'base64')
  if (buf.length !== KEY_LEN) return undefined
  // 표준·URL-safe 알파벳 모두 받되, 패딩은 정규형(`=` 하나)만 허용한다.
  const canonical = buf.toString('base64')
  const urlSafe = canonical.replace(/\+/g, '-').replace(/\//g, '_')
  return text === canonical || text === urlSafe ? buf : undefined
}

/** `id:base64` 쉼표 목록. 첫 항목이 새 암호화에 쓰는 키다. 오류 메시지에 받은 값을 넣지 않는다. */
export function parseKeyring(value: string): Keyring {
  const keys = new Map<string, Buffer>()
  let primaryId = ''
  const entries = value.split(',')
  for (const [i, entry] of entries.entries()) {
    const n = i + 1
    const sep = entry.indexOf(':')
    if (sep < 0) throw new SecretBoxError(`${n}번째 키가 \`id:base64\` 형식이 아닙니다.`)
    const id = entry.slice(0, sep)
    if (!ID_RE.test(id)) throw new SecretBoxError(`${n}번째 키의 id는 영문·숫자·\`_\`·\`-\` 1~32자여야 합니다.`)
    if (keys.has(id)) throw new SecretBoxError(`키 id가 중복되었습니다(${id}).`)
    const key = decodeKey(entry.slice(sep + 1))
    if (!key) throw new SecretBoxError(`${n}번째 키(${id})는 base64로 디코딩한 길이가 정확히 32바이트여야 합니다.`)
    keys.set(id, key)
    if (i === 0) primaryId = id
  }
  return { primaryId, keys }
}

const fail = (): never => {
  throw new SecretBoxError('비밀값을 복호화할 수 없습니다(형식 오류, 알 수 없는 키, 또는 변조·aad 불일치).')
}

function parseToken(token: string): { keyId: string; payload: Buffer } {
  const parts = token.split(':')
  if (parts.length !== 3 || parts[0] !== VERSION || !ID_RE.test(parts[1]!)) return fail()
  // 같은 암호문에 토큰이 하나만 있도록 정규형 base64url만 받는다(느슨한 디코더는 쓰레기·남는 비트를 무시한다).
  if (!/^[A-Za-z0-9_-]+$/.test(parts[2]!)) return fail()
  const payload = Buffer.from(parts[2]!, 'base64url')
  if (payload.toString('base64url') !== parts[2]) return fail()
  if (payload.length < IV_LEN + TAG_LEN) return fail()
  return { keyId: parts[1]!, payload }
}

export function createSecretBox(keyring: Keyring): SecretBox {
  const primary = keyring.keys.get(keyring.primaryId)
  if (!primary) throw new SecretBoxError('키 목록에 주 키가 없습니다.')
  for (const k of keyring.keys.values()) {
    if (k.length !== KEY_LEN) throw new SecretBoxError('키 길이가 32바이트가 아닙니다.')
  }
  return {
    encrypt(plaintext, aad) {
      const iv = randomBytes(IV_LEN)
      const cipher = createCipheriv('aes-256-gcm', primary, iv, { authTagLength: TAG_LEN })
      if (aad !== undefined) cipher.setAAD(Buffer.from(aad, 'utf8'))
      const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      const body = Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64url')
      return `${VERSION}:${keyring.primaryId}:${body}`
    },
    decrypt(token, aad) {
      const { keyId, payload } = parseToken(token)
      const key = keyring.keys.get(keyId)
      if (!key) return fail()
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, IV_LEN), { authTagLength: TAG_LEN })
        if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf8'))
        decipher.setAuthTag(payload.subarray(payload.length - TAG_LEN))
        const ct = payload.subarray(IV_LEN, payload.length - TAG_LEN)
        return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
      } catch {
        // node 내부 오류 메시지를 그대로 노출하지 않는다.
        return fail()
      }
    },
    needsRotation(token) {
      return parseToken(token).keyId !== keyring.primaryId
    },
  }
}
