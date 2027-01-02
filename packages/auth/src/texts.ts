import type { SignInPolicy } from './contract.ts'

/** 서버가 내는 글의 언어: 설정 안내, 명령의 출력, 입력 칸의 오류, 경고. 화면의 글은 `createAuthClient({ messages })`로 바꾼다. */
export type AuthLanguage = 'ko' | 'en'

const ko = {
  setupNeeded: (service: string, adopted: boolean) =>
    adopted ? `${service}의 로그인 계정을 만들어야 합니다.` : `${service}의 초기 설정이 필요합니다.`,
  openLink: '24시간 안에 아래 링크를 여세요. 한 번만 사용할 수 있습니다.',
  enterSetupKey: (key: string) => `다른 주소로 접속하면 그 주소의 /setup에서 키를 입력하세요: ${key}`,
  newSetupKey: (command: string) => `새 키 발급: ${command} setup key`,

  accountBlocked: '이 계정으로는 로그인할 수 없습니다. 관리자에게 문의하세요.',
  usernameRequired: '사용자 이름을 입력하세요.',
  emailFormat: '이메일 주소를 확인하세요.',
  organizationRequired: '조직 이름을 입력하세요.',
  organizationTooLong: '조직 이름은 100자를 넘을 수 없습니다.',
  policyNotAllowed: '이 서버에서 사용할 수 없는 로그인 방식입니다.',
  usernameFormat: '사용자 이름은 3~32자여야 합니다. 영문 소문자, 숫자, _ . -만 사용하고 영문이나 숫자로 시작하세요.',
  passwordTooShort: (min: number) => `비밀번호는 ${min}자 이상이어야 합니다.`,
  passwordTooLong: (max: number) => `비밀번호는 ${max}자를 넘을 수 없습니다.`,
  passwordTooCommon: '흔히 쓰는 비밀번호입니다. 다른 비밀번호를 입력하세요.',
  passwordContainsName: '비밀번호에 사용자 이름이나 서비스 이름을 넣을 수 없습니다.',

  eventNotRecorded: (action: string, reason: string) => `${action}을 기록하지 못했습니다: ${reason}`,
  sessionsNotClosed: (reason: string) =>
    `끊은 세션의 연결을 닫지 못했습니다(onSessionsEnded): ${reason}. 세션은 이미 끊겼습니다. 열린 연결은 다음에 확인할 때 닫힙니다.`,
  untrustedProxy: (address: string) =>
    `프록시(${address})가 X-Forwarded-For를 보내지만 TRUST_PROXY에 없습니다. 모든 사람이 이 주소 하나로 보여, 남이 틀린 비밀번호로 다른 사람의 새 브라우저까지 막을 수 있습니다. TRUST_PROXY에 이 주소나 대역을 적으세요.`,
  requiredButNotOffered: '이 서버는 2단계 인증이 필수인데 secondFactor 옵션이 없습니다. 아직 등록하지 않은 사람은 로그인할 수 없습니다.',
  totpUnreadable:
    '저장된 인증 앱의 비밀값을 읽지 못했습니다. SECRET_ENCRYPTION_KEYS에서 옛 키를 지웠으면 다시 더하세요. 그동안은 복구 코드나 패스키로 로그인합니다.',
  passkeysMoved: (count: number, host: string) =>
    `PUBLIC_URL의 호스트가 달라져 쓸 수 없는 패스키가 ${count}개 있습니다. 주소를 되돌리거나, 지금 주소(${host})에서 다시 등록하세요.`,
  emailTaken: (username: string, id: string, holder: string) =>
    `${username} 계정(${id})의 이메일은 ${holder} 계정과 겹칩니다. 이 계정은 이메일이 아니라 사용자 이름 ${username}(으)로 로그인합니다. 쓰는 사람에게 알려 주세요.`,
  passkeyTaken: (username: string, name: string) =>
    `${username} 계정의 패스키 ‘${name}’은(는) 이미 다른 계정에 등록되어 있어 옮기지 않았습니다. 이 계정에서 다시 등록하세요.`,

  setupFirst: '초기 설정을 먼저 마치세요. 로그인 방식은 초기 설정에서 고릅니다.',
  noPolicyInCloud: 'cloud에는 서버 전체의 로그인 방식이 없습니다.',
  noSetupInCloud: 'cloud에는 첫 설정이 없습니다.',
  setupDone: (command: string) => `이미 초기 설정을 마쳤습니다. 로그인할 수 없으면 ${command} admin reset-link를 사용하세요.`,
  usernameNeeded: '사용자 이름을 입력하세요. 계정이 하나일 때만 생략할 수 있습니다.',
  noSuchAccount: (username: string, command: string) => `계정이 없습니다: ${username}. ${command} admin list로 확인하세요.`,
  onlyOneAccount: '이 서비스의 계정은 하나입니다.',
  cannotRequire: '이 서비스에는 2단계 인증을 등록하는 화면이 없습니다. 필수로 바꾸면 아무도 로그인할 수 없어 바꾸지 않았습니다.',

  nothingSealed: '이 서비스는 2단계 인증을 쓰지 않아 다시 암호화할 값이 없습니다.',

  usage: [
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
    '  secrets renew   인증 앱의 비밀값을 SECRET_ENCRYPTION_KEYS의 첫 키로 다시 암호화합니다',
  ],
  policy: { password: '비밀번호', password_and_second_factor: '비밀번호와 2단계 인증' } satisfies Record<SignInPolicy, string>,
  usernameTaken: '이미 있는 사용자 이름입니다.',
  noAccounts: '계정이 없습니다.',
  adminCreated: (username: string) => `관리자를 만들었습니다: ${username}`,
  adminGranted: (username: string) => `관리자로 지정했습니다: ${username}`,
  recoveryLink: (username: string) =>
    `${username} 계정의 복구 링크입니다. 24시간 안에 한 번만 사용할 수 있습니다. 이전에 발급한 링크는 무효가 됩니다.`,
  recoveryDropsSecondFactor: '링크로 비밀번호를 정하면 인증 앱, 복구 코드, 패스키가 모두 지워집니다.',
  recoveryKeepsSecondFactor: (option: string) =>
    `2단계 인증은 그대로입니다. 인증 기기와 복구 코드를 모두 잃었으면 ${option}를 붙여 다시 발급하세요.`,
  enterRecoveryKey: (key: string) => `다른 주소로 접속하면 그 주소의 /recover에서 키를 입력하세요: ${key}`,
  policyChanged: (policy: string) => `로그인 방식을 바꿨습니다: ${policy}`,
  policyIs: (policy: string) => `로그인 방식: ${policy}`,
  policyAppliesSoon: '실행 중인 서버에는 10초 안에 적용됩니다.',
  weakSessionsEnded: '2단계 인증을 거치지 않은 로그인은 모두 끊었습니다.',
  stillTwoSteps: (names: string) => `2단계 인증을 켠 계정은 그대로 두 단계를 거칩니다: ${names}`,
  notEnrolled: (names: string) => `아직 2단계 인증을 등록하지 않은 계정: ${names}`,
  enrollNow: '비밀번호를 아는 사람이 먼저 등록할 수 있습니다. 지금 바로 로그인해 등록하세요.',
  noRecoveryCodes: (names: string) => `복구 코드가 없는 계정: ${names}`,
  signInForCodes: '다음에 로그인하면 복구 코드가 나옵니다. 그 전에 기기를 잃으면 들어올 수 없으니 지금 로그인해 보관하세요.',
  secretsRenewed: (count: number, key: string) => `인증 앱 ${count}개를 첫 키(${key})로 다시 암호화했습니다.`,
  secretsCurrent: (key: string) => `인증 앱이 모두 이미 첫 키(${key})를 씁니다.`,
  oldKeysUnused: '로그인에는 이제 옛 키가 필요 없습니다.',
  secretsLeft: (counts: string) => `아직 옛 키가 필요한 인증 앱이 있습니다. 키를 빼지 마세요. ${counts}`,
  keyCount: (key: string, count: number) => `${key}: ${count}개`,
  secretsUnreadable: (names: string) =>
    `읽지 못한 계정: ${names}\nSECRET_ENCRYPTION_KEYS에서 이미 뺀 키가 있으면 뒤에 다시 더하고 이 명령을 다시 실행하세요. 키를 잃었으면 admin reset-link --reset-2fa로 그 계정이 새로 등록하게 하세요.`,
  secretsRunAgain: '모든 서버를 새 키로 다시 시작한 뒤 이 명령을 다시 실행하세요.',
  onlyKey: (key: string) =>
    `이 서버가 아는 키는 ${key} 하나입니다. SECRET_ENCRYPTION_KEYS에 키를 더했으면 docker compose up -d로 다시 시작한 뒤 이 명령을 다시 실행하세요. docker compose restart는 바뀐 .env를 읽지 않습니다.`,
  askPassword: '새 비밀번호(12자 이상): ',
  askAgain: '한 번 더: ',
  noPassword: '비밀번호를 받지 못했습니다.',
  passwordsDiffer: '두 비밀번호가 다릅니다.',
}

export type Texts = typeof ko

const en: Texts = {
  setupNeeded: (service, adopted) => (adopted ? `${service} needs an account to sign in with.` : `${service} needs its first setup.`),
  openLink: 'Open this link within 24 hours. It works once.',
  enterSetupKey: (key) => `If you use another address, open /setup there and enter the key: ${key}`,
  newSetupKey: (command) => `To get a new key: ${command} setup key`,

  accountBlocked: 'This account cannot sign in. Contact an administrator.',
  usernameRequired: 'Enter a username.',
  emailFormat: 'Check the email address.',
  organizationRequired: 'Enter an organization name.',
  organizationTooLong: 'The organization name can have at most 100 characters.',
  policyNotAllowed: 'This server does not offer this way to sign in.',
  usernameFormat: 'A username has 3 to 32 characters: lowercase letters, digits, _ . and -. It starts with a letter or a digit.',
  passwordTooShort: (min) => `The password needs at least ${min} characters.`,
  passwordTooLong: (max) => `The password can have at most ${max} characters.`,
  passwordTooCommon: 'Many people use this password. Enter a different one.',
  passwordContainsName: 'The password cannot contain the username or the name of the service.',

  eventNotRecorded: (action, reason) => `could not record ${action}: ${reason}`,
  sessionsNotClosed: (reason) =>
    `could not close the connections of ended sessions (onSessionsEnded): ${reason}. The sessions have ended. Open connections close at the next check.`,
  untrustedProxy: (address) =>
    `a proxy (${address}) sends X-Forwarded-For but is not in TRUST_PROXY. Everybody looks like this one address, so wrong passwords from one person can block new browsers of everybody else. Add this address or its range to TRUST_PROXY.`,
  requiredButNotOffered:
    'this server requires a second factor but has no secondFactor option. People who have not added one cannot sign in.',
  totpUnreadable:
    'could not read the stored secret of an authenticator app. If you removed an old key from SECRET_ENCRYPTION_KEYS, put it back. Until then, sign in with a recovery code or a passkey.',
  passkeysMoved: (count, host) =>
    `the host in PUBLIC_URL has changed, so ${count} passkey(s) no longer work. Change the address back, or add them again at ${host}.`,
  emailTaken: (username, id, holder) =>
    `the email of ${username} (${id}) is already used by ${holder}. This account signs in with the username ${username}, not with the email. Tell its owner.`,
  passkeyTaken: (username, name) =>
    `the passkey "${name}" of ${username} is already registered to another account and was not moved. Add it again in this account.`,

  setupFirst: 'Finish the first setup first. It asks how people sign in.',
  noPolicyInCloud: 'cloud has no sign-in policy for the whole server.',
  noSetupInCloud: 'cloud has no first setup.',
  setupDone: (command) => `The first setup is already done. If you cannot sign in, use ${command} admin reset-link.`,
  usernameNeeded: 'Enter a username. You can leave it out only when there is one account.',
  noSuchAccount: (username, command) => `There is no account named ${username}. ${command} admin list shows the accounts.`,
  onlyOneAccount: 'This service has only one account.',
  cannotRequire: 'This service has no page to add a second factor. Nobody could sign in if it were required, so nothing was changed.',

  nothingSealed: 'This service does not use a second factor, so there is nothing to encrypt again.',

  usage: [
    '  setup key       print a new setup key and link. The previous key stops working',
    '  admin create <username> [organization name]',
    '                  create an admin. Before the first setup, this also finishes it',
    '  admin list      list the accounts and their roles',
    '  admin grant <username>',
    '                  make an account an admin',
    '  admin reset-link [username] [--reset-2fa]',
    '                  print a recovery link that sets a new password (24 hours, once)',
    '                  --reset-2fa: using the link also removes the second factor and passkeys',
    '  admin sign-in-policy [password|password-and-second-factor]',
    '                  show or change how people sign in',
    '  secrets renew   encrypt the secrets of authenticator apps again with the first key in SECRET_ENCRYPTION_KEYS',
  ],
  policy: { password: 'password', password_and_second_factor: 'password and second factor' },
  usernameTaken: 'This username is taken.',
  noAccounts: 'There are no accounts.',
  adminCreated: (username) => `Created the admin ${username}.`,
  adminGranted: (username) => `${username} is now an admin.`,
  recoveryLink: (username) => `Recovery link for ${username}. It works once, within 24 hours. Links created earlier no longer work.`,
  recoveryDropsSecondFactor: 'Setting a password with this link removes the authenticator app, the recovery codes and all passkeys.',
  recoveryKeepsSecondFactor: (option) =>
    `The second factor stays on. If both the device and the recovery codes are lost, create the link again with ${option}.`,
  enterRecoveryKey: (key) => `If you use another address, open /recover there and enter the key: ${key}`,
  policyChanged: (policy) => `Changed how people sign in: ${policy}`,
  policyIs: (policy) => `People sign in with: ${policy}`,
  policyAppliesSoon: 'Running servers follow within 10 seconds.',
  weakSessionsEnded: 'Everybody who signed in without a second factor is signed out.',
  stillTwoSteps: (names) => `Accounts with a second factor still need it: ${names}`,
  notEnrolled: (names) => `Accounts without a second factor: ${names}`,
  enrollNow: 'Anybody who knows the password can add one first. Sign in and add it now.',
  noRecoveryCodes: (names) => `Accounts without recovery codes: ${names}`,
  signInForCodes:
    'They get codes the next time they sign in. Losing the device before that locks them out, so sign in now and keep the codes.',
  secretsRenewed: (count, key) => `Encrypted ${count} authenticator app(s) again with the first key (${key}).`,
  secretsCurrent: (key) => `Every authenticator app already uses the first key (${key}).`,
  oldKeysUnused: 'Signing in no longer needs the old keys.',
  secretsLeft: (counts) => `Some authenticator apps still need an old key. Do not remove it. ${counts}`,
  keyCount: (key, count) => `${key}: ${count}`,
  secretsUnreadable: (names) =>
    `Could not read the secrets of: ${names}\nIf you already removed a key from SECRET_ENCRYPTION_KEYS, add it back at the end and run this command again. If the key is lost, let these accounts enroll again with admin reset-link --reset-2fa.`,
  secretsRunAgain: 'Restart every server with the new keys, then run this command again.',
  onlyKey: (key) =>
    `This server knows only one key, ${key}. If you added a key to SECRET_ENCRYPTION_KEYS, restart with docker compose up -d and run this command again. docker compose restart does not read the changed .env.`,
  askPassword: 'New password (12 characters or more): ',
  askAgain: 'Again: ',
  noPassword: 'No password was given.',
  passwordsDiffer: 'The two passwords are different.',
}

const TEXTS: Record<AuthLanguage, Texts> = { ko, en }

export const textsOf = (language: AuthLanguage = 'ko'): Texts => TEXTS[language]
