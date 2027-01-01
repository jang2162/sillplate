import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { HttpProblem } from '@sillplate/http'
import type { Auth, SignInPolicyReport } from './auth.ts'
import { CommandError } from './command-error.ts'
import type { SignInPolicy } from './contract.ts'

/** 서비스의 사용법에 이어 붙인다. */
export const authUsage: readonly string[] = [
  '  setup key       새 설정 키와 링크를 출력합니다. 이전 키는 무효가 됩니다',
  '  admin create <사용자 이름> [조직 이름]',
  '                  관리자를 만듭니다. 초기 설정 전이면 초기 설정도 끝납니다',
  '  admin list      계정과 역할을 표시합니다',
  '  admin grant <사용자 이름>',
  '                  계정을 관리자로 지정합니다',
  '  admin reset-link [사용자 이름] [--reset-2fa]',
  '                  비밀번호를 변경하는 복구 링크를 출력합니다(24시간, 한 번)',
  '                  --reset-2fa: 그 링크를 사용할 때 2단계 인증과 패스키도 지웁니다',
  '  admin sign-in-policy [password|password-and-second-factor]',
  '                  서버의 로그인 방식을 표시하거나 바꿉니다',
]

const RESET_2FA = '--reset-2fa'

const POLICIES: Record<SignInPolicy, { argument: string; label: string }> = {
  password: { argument: 'password', label: '비밀번호' },
  password_and_second_factor: { argument: 'password-and-second-factor', label: '비밀번호와 2단계 인증' },
}

export type AuthCommand =
  | { name: 'setup key' | 'admin list' }
  | { name: 'admin create'; username: string; organizationName?: string }
  | { name: 'admin grant'; username: string }
  | { name: 'admin reset-link'; username?: string; resetSecondFactor: boolean }
  | { name: 'admin sign-in-policy'; policy?: SignInPolicy }

/** 이 패키지의 명령이 아니거나 인자가 틀리면 null. DB에 붙기 전에 부른다. */
export function parseAuthCommand(args: readonly string[]): AuthCommand | null {
  const [group, verb, ...given] = args
  const name = `${group} ${verb}`
  if (name === 'admin reset-link') {
    const [username, ...more] = given.filter((a) => a !== RESET_2FA)
    if (more.length > 0 || username?.startsWith('-')) return null
    return { name, username, resetSecondFactor: given.includes(RESET_2FA) }
  }
  if (name === 'admin sign-in-policy') {
    const [argument, ...more] = given
    const policy = (Object.keys(POLICIES) as SignInPolicy[]).find((p) => POLICIES[p].argument === argument)
    return more.length > 0 || (argument !== undefined && !policy) ? null : { name, policy }
  }
  const [first, second, ...rest] = given
  if (rest.length > 0 || given.includes(RESET_2FA)) return null
  if ((name === 'setup key' || name === 'admin list') && first === undefined) return { name }
  if (name === 'admin create' && first) return { name, username: first, organizationName: second }
  if (second !== undefined) return null
  if (name === 'admin grant' && first) return { name, username: first }
  return null
}

export type AuthCliIo = {
  /** 표준 출력. 키와 링크가 나가므로 로거를 주지 않는다. */
  out(line: string): void
  err(line: string): void
  /** 기본은 `askNewPassword`. */
  askNewPassword?(): Promise<string>
}

/** 종료 코드: 성공 0, 실패 1. DB에 닿지 못한 것 같은 예상 밖의 오류는 던진다. */
export async function runAuthCommand(auth: Auth, command: AuthCommand, io: AuthCliIo): Promise<number> {
  try {
    await execute(auth, command, io)
    return 0
  } catch (e) {
    if (!(e instanceof HttpProblem) && !(e instanceof CommandError)) throw e
    for (const line of messagesOf(e)) io.err(line)
    return 1
  }
}

function messagesOf(e: HttpProblem | CommandError): string[] {
  if (e instanceof CommandError) return [e.message]
  if (e.reason === 'username_taken') return ['이미 있는 사용자 이름입니다.']
  return e.errors?.map((f) => f.userMessage ?? `${f.path}: ${f.message}`) ?? [e.message]
}

async function execute(auth: Auth, command: AuthCommand, io: AuthCliIo): Promise<void> {
  switch (command.name) {
    case 'setup key':
      return auth.createSetupKey(io.out)
    case 'admin list': {
      const accounts = await auth.listAccounts()
      const width = Math.max(0, ...accounts.map((a) => a.username.length))
      for (const { username, role } of accounts) io.out(`${username.padEnd(width)}  ${role}`)
      if (accounts.length === 0) io.out('계정이 없습니다.')
      return
    }
    case 'admin create': {
      const { username, organizationName } = command
      await auth.createAdmin({ username, password: await (io.askNewPassword ?? askNewPassword)(), organizationName })
      io.out(`관리자를 만들었습니다: ${username.toLowerCase()}`)
      return
    }
    case 'admin grant':
      await auth.grantAdmin(command.username)
      io.out(`관리자로 지정했습니다: ${command.username.toLowerCase()}`)
      return
    case 'admin sign-in-policy':
      return describePolicy(
        command.policy ? await auth.setSignInPolicy(command.policy) : { ...(await auth.signInPolicy()), changed: false },
        io,
      )
    case 'admin reset-link': {
      const { resetSecondFactor } = command
      const { username, url, key, secondFactor } = await auth.createRecoveryLink(command.username, { resetSecondFactor })
      io.out(`${username} 계정의 복구 링크입니다. 24시간 안에 한 번만 사용할 수 있습니다. 이전에 발급한 링크는 무효가 됩니다.`)
      if (resetSecondFactor) io.out('링크로 비밀번호를 정하면 인증 앱, 복구 코드, 패스키가 모두 지워집니다.')
      else if (secondFactor) io.out(`2단계 인증은 그대로입니다. 인증 기기와 복구 코드를 모두 잃었으면 ${RESET_2FA}를 붙여 다시 발급하세요.`)
      io.out('')
      io.out(`  ${url}`)
      io.out('')
      io.out(`다른 주소로 접속하면 그 주소의 /recover에서 키를 입력하세요: ${key}`)
    }
  }
}

function describePolicy({ policy, changed, accounts }: SignInPolicyReport & { changed: boolean }, io: AuthCliIo): void {
  const { argument, label } = POLICIES[policy]
  const required = policy !== 'password'
  const names = (some: typeof accounts) => some.map((a) => a.username).join(', ')
  if (changed) {
    io.out(`로그인 방식을 바꿨습니다: ${label} (${argument})`)
    io.out('실행 중인 서버에는 10초 안에 적용됩니다.')
    if (required) io.out('2단계 인증을 거치지 않은 로그인은 모두 끊었습니다.')
  } else {
    io.out(`로그인 방식: ${label} (${argument})`)
  }
  const on = accounts.filter((a) => a.secondFactor)
  if (!required) {
    if (changed && on.length > 0) io.out(`2단계 인증을 켠 계정은 그대로 두 단계를 거칩니다: ${names(on)}`)
    return
  }
  const without = accounts.filter((a) => !a.secondFactor)
  if (without.length > 0) {
    io.out('')
    io.out(`아직 2단계 인증을 등록하지 않은 계정: ${names(without)}`)
    io.out('비밀번호를 아는 사람이 먼저 등록할 수 있습니다. 지금 바로 로그인해 등록하세요.')
  }
  const noCodes = on.filter((a) => a.recoveryCodes === 0)
  if (noCodes.length > 0) {
    io.out('')
    io.out(`복구 코드가 없는 계정: ${names(noCodes)}`)
    io.out('다음에 로그인하면 복구 코드가 나옵니다. 그 전에 기기를 잃으면 들어올 수 없으니 지금 로그인해 보관하세요.')
  }
}

/** 터미널이면 글자를 보이지 않고 두 번 묻는다. 아니면 표준 입력의 첫 줄을 읽는다. */
export async function askNewPassword(input: NodeJS.ReadStream = process.stdin, output: Writable = process.stderr): Promise<string> {
  const terminal = input.isTTY === true
  // readline이 친 글자를 되돌려 쓰는 곳이다. 아무 데도 쓰지 않는다.
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
  const lines = createInterface({ input, output: terminal ? silent : undefined, terminal })
  const iterator = lines[Symbol.asyncIterator]()
  const ask = async (prompt: string) => {
    if (terminal) output.write(prompt)
    const { value, done } = await iterator.next()
    if (terminal) output.write('\n')
    if (done) throw new CommandError('비밀번호를 받지 못했습니다.')
    return value
  }
  // 터미널을 raw 모드로 쓰는 동안 Ctrl+C는 신호가 아니라 글자로 온다.
  lines.on('SIGINT', () => lines.close())
  try {
    const password = await ask('새 비밀번호(12자 이상): ')
    if (terminal && password !== (await ask('한 번 더: '))) throw new CommandError('두 비밀번호가 다릅니다.')
    return password
  } finally {
    lines.close()
  }
}
