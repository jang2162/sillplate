import { expect, expectTypeOf, test } from 'vitest'
import { z } from 'zod'
import { checkConfig, coreBase, encryptionConfig, env, extendFragment, loadConfig, mergeFragments } from '../src/index.ts'
import type { ConfigFragment, CoreBaseValues, EncryptionValues } from '../src/index.ts'

// 0.2.0을 쓰는 앱들이 타입이 지워진 조각을 다루던 모양이다. 값의 타입을 살린 뒤에도 고치지 않고 컴파일돼야 한다(`pnpm typecheck`가 본다).
test('core value types', () => {
  expectTypeOf<CoreBaseValues['PUBLIC_URL']>().toEqualTypeOf<string>()
  expectTypeOf<CoreBaseValues['PORT']>().toEqualTypeOf<number>()
  expectTypeOf<CoreBaseValues['TELEMETRY_DISABLED']>().toEqualTypeOf<boolean>()
  expectTypeOf<CoreBaseValues['DEPLOYMENT_MODE']>().toEqualTypeOf<'selfhost' | 'cloud'>()
  expectTypeOf<CoreBaseValues['TRUST_PROXY']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<EncryptionValues>().toEqualTypeOf<{ SECRET_ENCRYPTION_KEYS: string }>()
})

test('the shapes apps already use still compile', () => {
  const erased = (coreBase as z.ZodObject<Record<string, z.ZodType>>).omit({ TRUST_PROXY: true })
  const omitted = extendFragment(coreBase, { HOST: { selfhostDefault: '127.0.0.1' } }).omit({ TRUST_PROXY: true, LOG_FORMAT: true })
  const picked = coreBase.pick({ PUBLIC_URL: true })
  const fragments: ConfigFragment[] = [omitted, encryptionConfig]
  const service = z.object({ NOTES_NAME: env(z.string().default('n'), { description: 'n' }) })
  const schema: ConfigFragment = mergeFragments(fragments, service)
  const values = loadConfig({
    core: fragments,
    service,
    env: { PUBLIC_URL: 'http://localhost', SECRET_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32).toString('base64')}` },
  }) as unknown as { PORT: number } & z.output<typeof service>

  expectTypeOf(omitted.shape.HOST).toEqualTypeOf(coreBase.shape.HOST)
  expect(values).toMatchObject({ PORT: 3000, HOST: '127.0.0.1', NOTES_NAME: 'n' })
  expect([Object.keys(erased.shape).includes('TRUST_PROXY'), 'PUBLIC_URL' in schema.shape]).toEqual([false, true])
  expect(checkConfig({ core: [picked], env: { PUBLIC_URL: 'http://localhost' } }).ok).toBe(true)
})
