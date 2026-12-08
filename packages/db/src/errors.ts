/** 체크섬·메이저 규칙·파일 이름 위반 등 마이그레이션 입력이 잘못됐을 때. 사람이 고쳐야 한다. */
export class MigrationError extends Error {
  override name = 'MigrationError'
}

/** 앱 시작 시 미적용 마이그레이션이 남아 있을 때. */
export class MigrationPendingError extends Error {
  override name = 'MigrationPendingError'
}
