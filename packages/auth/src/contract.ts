/** 서버와 화면이 함께 보는 모양(docs/guides/setup-contract.md). 화면의 묶음에 들어가므로 아무것도 import하지 않는다. */

export type SignInPolicy = 'password' | 'password_and_second_factor'

export type SessionUser = {
  id: string
  username: string
  name: string
  /** 이메일이 없는 계정은 null. */
  email: string | null
  role: 'admin' | 'user'
}

/** 등록할 수 있는 것. */
export type FactorMethod = 'totp' | 'passkey'
/** 로그인의 둘째 단계에서 낼 수 있는 것. */
export type SecondFactorMethod = FactorMethod | 'recovery_code'

/** `GET /api/auth/security`. 로그인한 사람의 보안 설정. `Time`은 서버에서 `Date`, 화면에서 글자다. */
export type SecurityOverview<Time = string> = {
  /** 이 서버는 2단계 인증이 필수다. 마지막 수단은 뺄 수 없다. */
  required: boolean
  /** 본인임을 확인한 지 10분이 안 됐다. 아니면 바꾸기 전에 `POST /api/auth/confirm`이 필요하다. */
  confirmed: boolean
  addable: FactorMethod[]
  totp: { createdAt: Time } | null
  recoveryCodesLeft: number
  passkeys: { id: string; name: string; createdAt: Time; lastUsedAt: Time | null }[]
}

/** `/api/config`에 싣는 것. 화면은 이것만 보고 그린다. */
export type PublicAuthConfig = {
  auth: {
    /** `cloud`에서는 첫 설정이 없어 null. */
    setup: { required: false } | { required: true; signInPolicies: SignInPolicy[]; previousToken: boolean } | null
    methods: string[]
    /** 이 서버에서 등록할 수 있는 2단계 인증. */
    secondFactors: FactorMethod[]
    singleAccount: boolean
  }
}
