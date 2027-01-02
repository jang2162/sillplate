import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { PasskeyRow } from './store.ts'

type Response<T extends (options: never) => unknown> = Parameters<T>[0] extends { response: infer R } ? R : never

/**
 * 옛 앱에서 옮겨 온 패스키의 줄 번호. 기기가 저장해 둔 옛 계정 표시(`user.id`)를 해시로 묶어 둔다. 표시를 둘 칸이 따로 없다.
 * 판 번호가 8이라, 여기서 등록한 줄(무작위, 판 7)과 겹치지 않는다.
 */
export function adoptedPasskeyId(userHandle: string, credentialId: string): string {
  const handle = Buffer.from(userHandle, 'base64url').toString('base64url')
  const id = createHash('sha256').update(`sillplate adopted passkey\n${handle}\n${credentialId}`).digest().subarray(0, 16)
  id[6] = (id[6]! & 0x0f) | 0x80
  id[8] = (id[8]! & 0x3f) | 0x80
  return id.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}
const isAdopted = ({ id }: PasskeyRow) => id[14] === '8'

/**
 * 기기가 저장해 둔 계정이 이 패스키의 주인인가. 서명에 들지 않는 값이라 이것만으로 사람을 고르지 않고, 어긋나면 받지 않는다.
 * 옮겨 온 패스키는 등록할 때의 표시 하나만 받고, 표시가 없으면 받지 않는다.
 */
function belongs(key: PasskeyRow, handle: unknown): boolean {
  if (isAdopted(key)) return typeof handle === 'string' && adoptedPasskeyId(handle, key.credentialId) === key.id
  return handle == null || Buffer.from(String(handle), 'base64url').toString() === key.userId
}

/**
 * 패스키의 서명을 만들고 확인하는 자리. 저장과 세션은 `second-factor.ts`가 한다.
 * 사용자 확인(지문, 얼굴, PIN)을 늘 요구한다. 그래서 패스키 하나가 두 단계를 모두 채운다(ADR-0007 「2차 인증과 패스키」).
 */
export function passkeyCeremonies(publicUrl: string, serviceName: string) {
  const { protocol, hostname, origin } = new URL(publicUrl)
  const local = hostname === 'localhost' || hostname.endsWith('.localhost')
  const transports = (names: string[]) =>
    names as NonNullable<Parameters<typeof generateRegistrationOptions>[0]['excludeCredentials']>[number]['transports']

  return {
    rpId: hostname,
    /** 브라우저는 https나 localhost에서만, 그리고 IP가 아닌 이름에서만 패스키를 쓴다. */
    usable: (protocol === 'https:' || local) && isIP(hostname.replace(/^\[|\]$/g, '')) === 0,

    registrationOptions(user: { id: string; username: string; name: string }, existing: PasskeyRow[]) {
      return generateRegistrationOptions({
        rpName: serviceName,
        rpID: hostname,
        userID: new TextEncoder().encode(user.id),
        userName: user.username,
        userDisplayName: user.name,
        attestationType: 'none',
        // 이미 등록한 기기에서 하나 더 만들지 않는다.
        excludeCredentials: existing.map((key) => ({ id: key.credentialId, transports: transports(key.transports) })),
        // 사용자 이름을 치지 않고 로그인하려면 기기에 저장되는 것이어야 한다.
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      })
    },

    /** 던지면 받지 않는 등록이다. 메시지는 주소가 다르다는 것처럼 고치는 데 쓸 만한 말이고 비밀값이 없다. */
    async verifyRegistration(response: unknown, challenge: string) {
      const { verified, registrationInfo } = await verifyRegistrationResponse({
        response: response as Response<typeof verifyRegistrationResponse>,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: hostname,
        requireUserVerification: true,
      })
      if (!verified) throw new Error('The registration could not be verified.')
      const { id, publicKey, counter, transports: via } = registrationInfo.credential
      return { credentialId: id, publicKey, counter, transports: via ?? [] }
    },

    signInOptions() {
      return generateAuthenticationOptions({ rpID: hostname, userVerification: 'required' })
    },

    /** 던지면 받지 않는 서명이다. 새 횟수를 돌려준다. */
    async verifySignIn(response: unknown, challenge: string, key: PasskeyRow): Promise<number> {
      if (!belongs(key, (response as { response?: { userHandle?: unknown } }).response?.userHandle)) {
        throw new Error('The passkey belongs to another account.')
      }
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response: response as Response<typeof verifyAuthenticationResponse>,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: hostname,
        requireUserVerification: true,
        credential: {
          id: key.credentialId,
          publicKey: new Uint8Array(key.publicKey),
          counter: key.counter,
          transports: transports(key.transports),
        },
      })
      if (!verified) throw new Error('The signature could not be verified.')
      return authenticationInfo.newCounter
    },
  }
}
