export type ComposeEnvironment = {
  env: Record<string, string>
  /** `_FILE`로 받아 컨테이너 안에서만 읽을 수 있는 변수. `checkConfig`의 `skip`에 그대로 준다. */
  unread: string[]
}

/**
 * `docker compose config --format json`의 출력에서 서비스 하나의 환경 변수를 꺼낸다(배포 전 검사용).
 * 출력에는 시크릿이 있다. 파일이나 명령 인자로 두지 말고 파이프로 받고, 오류에도 원문을 담지 않는다.
 */
export function composeEnvironment(text: string, service: string): ComposeEnvironment {
  let config: { services?: Record<string, { environment?: Record<string, string | null> }> } | null
  try {
    config = JSON.parse(text)
  } catch {
    // JSON.parse의 메시지는 입력의 일부를 담는다.
    throw new Error('docker compose config --format json의 출력이 아닙니다.')
  }
  const services = config?.services ?? {}
  if (!Object.hasOwn(services, service)) {
    throw new Error(`compose 설정에 서비스가 없습니다: ${service} (있는 서비스: ${Object.keys(services).join(', ') || '없음'})`)
  }
  const env: Record<string, string> = {}
  const unread: string[] = []
  for (const [key, value] of Object.entries(services[service]?.environment ?? {})) {
    // 값이 null이면 컨테이너에 전달되지 않는다.
    if (value === null) continue
    // compose는 출력을 다시 읽을 수 있게 `$`를 `$$`로 적는다.
    env[key] = String(value).replaceAll('$$', '$')
    if (key.endsWith('_FILE') && value !== '') unread.push(key.slice(0, -'_FILE'.length))
  }
  return { env, unread }
}
