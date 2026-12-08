export type ConfigIssue = { key: string; message: string }

export class ConfigError extends Error {
  readonly issues: ConfigIssue[]

  constructor(issues: ConfigIssue[]) {
    super(`설정 오류 ${issues.length}건:\n${issues.map((i) => `  - ${i.key}: ${i.message}`).join('\n')}`)
    this.name = 'ConfigError'
    this.issues = issues
  }
}
