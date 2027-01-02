/**
 * 브라우저의 패스키 API와 서버의 JSON을 잇는다. 화면의 묶음에 들어가므로 아무것도 import하지 않는다.
 * `PublicKeyCredential.toJSON()`을 쓰지 않는다. 없는 브라우저가 있고, 비밀번호 관리자가 바꿔 끼운 것에서 실패하기도 한다.
 */

export type Credentials = Pick<CredentialsContainer, 'create' | 'get'>

type Descriptor = { id: string; type: 'public-key'; transports?: string[] }
/** 서버가 준 등록 옵션. 바이트는 base64url 글자다. */
export type CreationOptions = Record<string, unknown> & {
  challenge: string
  user: { id: string; name: string; displayName: string }
  excludeCredentials?: Descriptor[]
}
export type RequestOptions = Record<string, unknown> & { challenge: string; allowCredentials?: Descriptor[] }

/** 이 화면에서 패스키를 쓸 수 있는가. `http`로 연 화면의 브라우저에는 이 API가 없다. */
export const browserCredentials = (): Credentials | null =>
  typeof PublicKeyCredential === 'function' && typeof navigator !== 'undefined' && navigator.credentials ? navigator.credentials : null

function toBytes(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

/** base64url. */
export function toText(buffer: ArrayBuffer): string {
  let raw = ''
  for (const byte of new Uint8Array(buffer)) raw += String.fromCharCode(byte)
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const descriptors = (list: Descriptor[] = []) => list.map((d) => ({ ...d, id: toBytes(d.id) }))

const common = (credential: PublicKeyCredential) => ({
  id: credential.id,
  rawId: toText(credential.rawId),
  type: credential.type,
  authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  clientExtensionResults: credential.getClientExtensionResults(),
})

export async function createPasskey(credentials: Credentials, options: CreationOptions): Promise<object> {
  const publicKey = {
    ...options,
    challenge: toBytes(options.challenge),
    user: { ...options.user, id: toBytes(options.user.id) },
    excludeCredentials: descriptors(options.excludeCredentials),
  } as unknown as PublicKeyCredentialCreationOptions
  const credential = (await credentials.create({ publicKey })) as PublicKeyCredential
  const response = credential.response as AuthenticatorAttestationResponse
  return {
    ...common(credential),
    response: {
      clientDataJSON: toText(response.clientDataJSON),
      attestationObject: toText(response.attestationObject),
      transports: response.getTransports?.() ?? [],
    },
  }
}

export async function usePasskey(credentials: Credentials, options: RequestOptions): Promise<object> {
  const publicKey = {
    ...options,
    challenge: toBytes(options.challenge),
    allowCredentials: descriptors(options.allowCredentials),
  } as unknown as PublicKeyCredentialRequestOptions
  const credential = (await credentials.get({ publicKey })) as PublicKeyCredential
  const response = credential.response as AuthenticatorAssertionResponse
  return {
    ...common(credential),
    response: {
      clientDataJSON: toText(response.clientDataJSON),
      authenticatorData: toText(response.authenticatorData),
      signature: toText(response.signature),
      userHandle: response.userHandle ? toText(response.userHandle) : undefined,
    },
  }
}

const DEVICES: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/Linux|CrOS/, 'Linux'],
]

/** 목록에서 알아볼 이름. 브라우저는 기기의 진짜 이름을 알려 주지 않는다. */
export function deviceName({ userAgent, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): string {
  const name = DEVICES.find(([pattern]) => pattern.test(userAgent))?.[1] ?? '패스키'
  return name === 'Mac' && maxTouchPoints > 1 ? 'iPad' : name
}
