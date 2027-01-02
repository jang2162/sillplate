import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url')
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest()

/** 시험에 필요한 만큼의 CBOR: 0 이상과 음수 정수, 글자, 바이트, 맵. */
function cbor(value: unknown): Buffer {
  const head = (major: number, n: number) =>
    n < 24
      ? Buffer.from([(major << 5) | n])
      : n < 256
        ? Buffer.from([(major << 5) | 24, n])
        : Buffer.from([(major << 5) | 25, n >> 8, n & 255])
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value])
  const entries = [...(value as Map<unknown, unknown>)]
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])])
}

export type Tampering = {
  /** 화면이 열린 주소. 피싱 사이트를 흉내 낸다. */
  origin?: string
  rpId?: string
  /** 지문이나 PIN을 확인하지 않은 서명. */
  verified?: boolean
  counter?: number
  /** 기기가 보내는 계정 표시. 없애려면 null. */
  userHandle?: string | Uint8Array | null
}

/** 브라우저와 기기가 하는 일을 흉내 내는 패스키 하나. 서명은 진짜다. */
export class SoftwarePasskey {
  readonly id = randomBytes(32)
  readonly #key: KeyObject
  readonly #publicKey: Map<number, number | Buffer>
  readonly origin: string
  #counter = 0
  #userHandle: string | undefined

  constructor(origin: string) {
    this.origin = origin
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const { x, y } = publicKey.export({ format: 'jwk' })
    this.#key = privateKey
    // COSE: EC2, ES256, P-256.
    this.#publicKey = new Map<number, number | Buffer>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x!, 'base64url')],
      [-3, Buffer.from(y!, 'base64url')],
    ])
  }

  #authenticatorData(rpId: string, verified: boolean, counter: number, attested?: Buffer): Buffer {
    const flags = 0x01 | (verified ? 0x04 : 0) | (attested ? 0x40 : 0)
    const count = Buffer.alloc(4)
    count.writeUInt32BE(counter)
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)])
  }

  #clientData(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  }

  register(options: { challenge: string; rp: { id?: string }; user: { id: string } }, t: Tampering = {}) {
    this.#userHandle ??= options.user.id // 남의 계정에 다시 등록해도 기기가 기억하는 주인은 처음 사람이다.
    const length = Buffer.from([0, this.id.length])
    const attested = Buffer.concat([Buffer.alloc(16), length, this.id, cbor(this.#publicKey)])
    const authData = this.#authenticatorData(t.rpId ?? options.rp.id!, t.verified ?? true, t.counter ?? this.#counter, attested)
    const attestation = new Map<string, unknown>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData],
    ])
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.#clientData('webauthn.create', options.challenge, t.origin ?? this.origin)),
        attestationObject: b64(cbor(attestation)),
        transports: ['internal', 'hybrid'],
      },
    }
  }

  signIn(options: { challenge: string; rpId?: string }, t: Tampering = {}) {
    const clientData = this.#clientData('webauthn.get', options.challenge, t.origin ?? this.origin)
    const authData = this.#authenticatorData(t.rpId ?? options.rpId!, t.verified ?? true, t.counter ?? ++this.#counter)
    const signature = createSign('sha256').update(authData).update(sha256(clientData)).sign(this.#key)
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(signature),
        userHandle: t.userHandle === undefined ? this.#userHandle : t.userHandle === null ? undefined : b64(t.userHandle),
      },
    }
  }
}

/** `navigator.credentials`의 모양으로 감싼다. 화면 쪽 코드가 글자와 바이트를 제대로 옮기는지 진짜 서명으로 본다. */
export function browserCredentials(key: SoftwarePasskey): Pick<CredentialsContainer, 'create' | 'get'> {
  const buffer = (text: string) => new Uint8Array(Buffer.from(text, 'base64url')).buffer
  const text = (source: BufferSource) =>
    b64(ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source))
  const credential = (made: { id: string; response: Record<string, unknown> }, transports?: string[]) => {
    const { transports: _, ...bytes } = made.response
    return {
      id: made.id,
      rawId: buffer(made.id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      getClientExtensionResults: () => ({}),
      response: {
        ...Object.fromEntries(Object.entries(bytes).map(([name, value]) => [name, typeof value === 'string' ? buffer(value) : null])),
        ...(transports ? { getTransports: () => transports } : {}),
      },
    } as unknown as Credential
  }
  return {
    async create(options) {
      const { challenge, rp, user, excludeCredentials = [] } = options!.publicKey!
      if (excludeCredentials.some(({ id }) => text(id) === b64(key.id))) throw new DOMException('registered', 'InvalidStateError')
      return credential(key.register({ challenge: text(challenge), rp, user: { id: text(user.id) } }), ['internal', 'hybrid'])
    },
    async get(options) {
      const { challenge, rpId } = options!.publicKey!
      return credential(key.signIn({ challenge: text(challenge), rpId }))
    },
  }
}
