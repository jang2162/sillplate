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

/** `/api/config`에 싣는 것. 화면은 이것만 보고 그린다. */
export type PublicAuthConfig = {
  auth: {
    /** `cloud`에서는 첫 설정이 없어 null. */
    setup: { required: false } | { required: true; signInPolicies: SignInPolicy[]; previousToken: boolean } | null
    methods: string[]
    secondFactors: string[]
    singleAccount: boolean
  }
}
