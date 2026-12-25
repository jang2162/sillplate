export type ConfigIssueCode = 'required' | 'invalid' | 'file_conflict' | 'file_unreadable' | 'renamed' | 'cloud_unsupported'

/** core가 만드는 오류에는 언제나 `code`가 있다. 서비스가 직접 만든 오류를 섞을 수 있게 타입에서는 선택이다. */
export type ConfigIssue = { key: string; message: string; code?: ConfigIssueCode }

export class ConfigError extends Error {
  readonly issues: ConfigIssue[]

  constructor(issues: ConfigIssue[]) {
    super(`설정 오류 ${issues.length}건:\n${issues.map((i) => `  - ${i.key}: ${i.message}`).join('\n')}`)
    this.name = 'ConfigError'
    this.issues = issues
  }
}
