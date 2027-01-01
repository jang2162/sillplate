import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { HttpProblem } from '@sillplate/http'
import type { Auth, SecretsReport, SignInPolicyReport } from './auth.ts'
import { CommandError } from './command-error.ts'
import type { SignInPolicy } from './contract.ts'
import { textsOf } from './texts.ts'
import type { AuthLanguage, Texts } from './texts.ts'

/** 서비스의 사용법에 이어 붙인다. 영어는 `authUsageIn('en')`. */
export const authUsage: readonly string[] = textsOf('ko').usage
export const authUsageIn = (language: AuthLanguage): readonly string[] => textsOf(language).usage

const RESET_2FA = '--reset-2fa'

const ARGUMENTS: Record<SignInPolicy, string> = {
  password: 'password',
  password_and_second_factor: 'password-and-second-factor',
}

export type AuthCommand =
  | { name: 'setup key' | 'admin list' | 'secrets renew' }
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
    const policy = (Object.keys(ARGUMENTS) as SignInPolicy[]).find((p) => ARGUMENTS[p] === argument)
    return more.length > 0 || (argument !== undefined && !policy) ? null : { name, policy }
  }
  const [first, second, ...rest] = given
  if (rest.length > 0 || given.includes(RESET_2FA)) return null
  if ((name === 'setup key' || name === 'admin list' || name === 'secrets renew') && first === undefined) return { name }
  if (name === 'admin create' && first) return { name, username: first, organizationName: second }
  if (second !== undefined) return null
  if (name === 'admin grant' && first) return { name, username: first }
  return null
}

export type AuthCliIo = {
  /** 표준 출력. 키와 링크가 나가므로 로거를 주지 않는다. */
  out(line: string): void
  err(line: string): void
  /** 기본은 `askNewPassword`. 서버의 언어로 묻는다. */
  askNewPassword?(): Promise<string>
}

/** 종료 코드: 성공 0, 실패 1. DB에 닿지 못한 것 같은 예상 밖의 오류는 던진다. */
export async function runAuthCommand(auth: Auth, command: AuthCommand, io: AuthCliIo): Promise<number> {
  try {
    await execute(auth, command, io)
    return 0
  } catch (e) {
    if (!(e instanceof HttpProblem) && !(e instanceof CommandError)) throw e
    for (const line of messagesOf(e, textsOf(auth.language))) io.err(line)
    return 1
  }
}

function messagesOf(e: HttpProblem | CommandError, texts: Texts): string[] {
  if (e instanceof CommandError) return [e.message]
  if (e.reason === 'username_taken') return [texts.usernameTaken]
  return e.errors?.map((f) => f.userMessage ?? `${f.path}: ${f.message}`) ?? [e.message]
}

async function execute(auth: Auth, command: AuthCommand, io: AuthCliIo): Promise<void> {
  const texts = textsOf(auth.language)
  switch (command.name) {
    case 'setup key':
      return auth.createSetupKey(io.out)
    case 'admin list': {
      const accounts = await auth.listAccounts()
      const width = Math.max(0, ...accounts.map((a) => a.username.length))
      for (const { username, role } of accounts) io.out(`${username.padEnd(width)}  ${role}`)
      if (accounts.length === 0) io.out(texts.noAccounts)
      return
    }
    case 'admin create': {
      const { username, organizationName } = command
      const ask = io.askNewPassword ?? (() => askNewPassword(process.stdin, process.stderr, auth.language))
      await auth.createAdmin({ username, password: await ask(), organizationName })
      io.out(texts.adminCreated(username.toLowerCase()))
      return
    }
    case 'admin grant':
      await auth.grantAdmin(command.username)
      io.out(texts.adminGranted(command.username.toLowerCase()))
      return
    case 'admin sign-in-policy':
      return describePolicy(
        command.policy ? await auth.setSignInPolicy(command.policy) : { ...(await auth.signInPolicy()), changed: false },
        io,
        texts,
      )
    case 'secrets renew':
      return describeSecrets(await auth.renewSecrets(), io, texts)
    case 'admin reset-link': {
      const { resetSecondFactor } = command
      const { username, url, key, secondFactor } = await auth.createRecoveryLink(command.username, { resetSecondFactor })
      io.out(texts.recoveryLink(username))
      if (resetSecondFactor) io.out(texts.recoveryDropsSecondFactor)
      else if (secondFactor) io.out(texts.recoveryKeepsSecondFactor(RESET_2FA))
      io.out('')
      io.out(`  ${url}`)
      io.out('')
      io.out(texts.enterRecoveryKey(key))
    }
  }
}

function describePolicy({ policy, changed, accounts }: SignInPolicyReport & { changed: boolean }, io: AuthCliIo, texts: Texts): void {
  const shown = `${texts.policy[policy]} (${ARGUMENTS[policy]})`
  const required = policy !== 'password'
  const names = (some: typeof accounts) => some.map((a) => a.username).join(', ')
  if (changed) {
    io.out(texts.policyChanged(shown))
    io.out(texts.policyAppliesSoon)
    if (required) io.out(texts.weakSessionsEnded)
  } else {
    io.out(texts.policyIs(shown))
  }
  const on = accounts.filter((a) => a.secondFactor)
  if (!required) {
    if (changed && on.length > 0) io.out(texts.stillTwoSteps(names(on)))
    return
  }
  const without = accounts.filter((a) => !a.secondFactor)
  if (without.length > 0) {
    io.out('')
    io.out(texts.notEnrolled(names(without)))
    io.out(texts.enrollNow)
  }
  const noCodes = on.filter((a) => a.recoveryCodes === 0)
  if (noCodes.length > 0) {
    io.out('')
    io.out(texts.noRecoveryCodes(names(noCodes)))
    io.out(texts.signInForCodes)
  }
}

/**
 * 옛 키를 아직 빼면 안 되면 실패로 끝난다. 배포 대본이 이 명령 뒤에 키를 빼더라도 멈춘다.
 * 아는 키가 하나뿐이어도 그렇다. 새 키를 읽지 않은 서버가 「옛 키가 필요 없다」고 하면 그 말을 믿고 하나뿐인 키를 뺀다.
 */
function describeSecrets({ primaryKey, renewed, left, unreadable, onlyKey }: SecretsReport, io: AuthCliIo, texts: Texts): void {
  if (renewed > 0) io.out(texts.secretsRenewed(renewed, primaryKey))
  const counts = Object.entries(left).map(([key, count]) => texts.keyCount(key, count))
  const problems = [
    ...(counts.length > 0 ? [texts.secretsLeft(counts.join(', '))] : []),
    ...(unreadable.length > 0 ? [texts.secretsUnreadable(unreadable.map((u) => u.username).join(', '))] : []),
  ]
  if (problems.length > 0 && unreadable.length === 0) problems.push(texts.secretsRunAgain)
  if (onlyKey) problems.push(texts.onlyKey(primaryKey))
  if (problems.length > 0) throw new CommandError(problems.join('\n'))
  if (renewed === 0) io.out(texts.secretsCurrent(primaryKey))
  io.out(texts.oldKeysUnused)
}

/** 터미널이면 글자를 보이지 않고 두 번 묻는다. 아니면 표준 입력의 첫 줄을 읽는다. */
export async function askNewPassword(
  input: NodeJS.ReadStream = process.stdin,
  output: Writable = process.stderr,
  language?: AuthLanguage,
): Promise<string> {
  const texts = textsOf(language)
  const terminal = input.isTTY === true
  // readline이 친 글자를 되돌려 쓰는 곳이다. 아무 데도 쓰지 않는다.
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
  const lines = createInterface({ input, output: terminal ? silent : undefined, terminal })
  const iterator = lines[Symbol.asyncIterator]()
  const ask = async (prompt: string) => {
    if (terminal) output.write(prompt)
    const { value, done } = await iterator.next()
    if (terminal) output.write('\n')
    if (done) throw new CommandError(texts.noPassword)
    return value
  }
  // 터미널을 raw 모드로 쓰는 동안 Ctrl+C는 신호가 아니라 글자로 온다.
  lines.on('SIGINT', () => lines.close())
  try {
    const password = await ask(texts.askPassword)
    if (terminal && password !== (await ask(texts.askAgain))) throw new CommandError(texts.passwordsDiffer)
    return password
  } finally {
    lines.close()
  }
}
