import { expect, test } from 'vitest'
import { z } from 'zod'
import {
  checkConfig,
  coreBase,
  encryptionConfig,
  formatConfigCheck,
  mergeFragments,
  publicConfig,
  renderConfigDocs,
  renderEnvExample,
  env,
} from '../src/index.ts'

const schema = mergeFragments([coreBase, encryptionConfig])
const good = { PUBLIC_URL: 'https://a.example.com', SECRET_ENCRYPTION_KEYS: 'k1:' + Buffer.alloc(32).toString('base64') }

test('publicConfig returns only public fields under their public keys', () => {
  const r = checkConfig({ core: [coreBase], env: { PUBLIC_URL: good.PUBLIC_URL } })
  if (!r.ok) throw new Error('expected success')
  expect(publicConfig(r.values, coreBase)).toEqual({ deploymentMode: 'selfhost', publicUrl: 'https://a.example.com' })
})

test('renderEnvExample documents required fields, defaults and secrets in schema order', () => {
  const out = renderEnvExample(coreBase)
  expect(out).toContain('# 외부에서 접속하는 주소. 링크·쿠키·OIDC 콜백·웹훅 생성에 쓴다.\n# (필수)\nPUBLIC_URL=https://app.example.com\n')
  expect(out).toContain('# 서버가 듣는 포트(1~65535).\nPORT=3000\n')
  expect(out).toContain('TELEMETRY_DISABLED=false\n')
  expect(out).toContain('# 신뢰할 프록시 IP·대역. 실제 클라이언트 IP 판단(감사 로그, rate limit)에 쓴다.\nTRUST_PROXY=\n')
  expect(out.indexOf('DEPLOYMENT_MODE=')).toBeLessThan(out.indexOf('PORT='))
  expect(out.endsWith('\n') && !out.endsWith('\n\n')).toBe(true)
  expect(renderEnvExample(encryptionConfig)).toContain(
    '# (필수)\n# (시크릿, SECRET_ENCRYPTION_KEYS_FILE로도 줄 수 있음)\nSECRET_ENCRYPTION_KEYS=k1:<base64 32바이트>\n',
  )
})

test('renderConfigDocs renders a markdown table', () => {
  const out = renderConfigDocs(schema, '코어 설정')
  expect(out.startsWith('# 코어 설정\n\n| 변수 | 필수 | 기본값 | 시크릿 | 공개 | 설명 |\n| --- | --- | --- | --- | --- | --- |\n')).toBe(
    true,
  )
  expect(out).toContain('| `PORT` | 아니오 | `3000` | 아니오 | 아니오 | 서버가 듣는 포트(1~65535). |')
  expect(out).toContain('| `PUBLIC_URL` | 예 | - | 아니오 | `publicUrl` |')
  expect(out).toContain('| `SECRET_ENCRYPTION_KEYS` | 예 | - | 예 | 아니오 |')
  expect(out.endsWith('\n')).toBe(true)
})

test('formatConfigCheck masks secrets on success', () => {
  const r = checkConfig({ core: [coreBase, encryptionConfig], env: good })
  const { text, exitCode } = formatConfigCheck(r, schema)
  expect(exitCode).toBe(0)
  expect(text.startsWith('설정 정상\n')).toBe(true)
  expect(text).toContain('SECRET_ENCRYPTION_KEYS=****')
  expect(text).toContain('PORT=3000')
  expect(text).not.toContain(good.SECRET_ENCRYPTION_KEYS)
})

test('formatConfigCheck prints issues and warnings with exit code 1', () => {
  const r = checkConfig({ core: [coreBase], env: { PORT_X: '1', PUBLIC_URL: '' } })
  const { text, exitCode } = formatConfigCheck(r, coreBase)
  expect(exitCode).toBe(1)
  expect(text).toContain('설정 오류 1건:\n  - PUBLIC_URL: 필수입니다.')
  const w = formatConfigCheck({ ok: false, issues: [{ key: 'A', message: 'm' }], warnings: ['w1'] }, coreBase)
  expect(w.text).toBe('설정 오류 1건:\n  - A: m\n경고: w1\n')
})

test('an optional field without a default is left empty, with its example only as a comment', () => {
  const optional = z.object({
    OTLP_URL: env(z.url().optional(), { description: '수집기 주소.', example: 'http://localhost:4318' }),
  })
  // 예시를 값으로 쓰면 .env로 복사했을 때 기능이 켜지고, 문서에는 기본값처럼 보인다.
  expect(renderEnvExample(optional)).toBe('# 수집기 주소.\n# 예) OTLP_URL=http://localhost:4318\nOTLP_URL=\n')
  expect(renderConfigDocs(optional, 't')).toContain('| `OTLP_URL` | 아니오 | - | 아니오 | 아니오 | 수집기 주소. |')
})
