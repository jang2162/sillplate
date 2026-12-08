import { expect, test } from 'vitest'
import { z } from 'zod'
import { booleanEnv, coreBase, encryptionConfig, env, getEnvMeta } from '../src/index.ts'

test('env attaches metadata to the outermost schema', () => {
  const s = env(z.string().default('x'), { description: 'd', secret: true })
  expect(getEnvMeta(s)).toEqual({ description: 'd', secret: true })
})

test('coreBase parses defaults', () => {
  const v = coreBase.parse({ PUBLIC_URL: 'https://a.example.com/' })
  expect(v).toMatchObject({
    DEPLOYMENT_MODE: 'selfhost',
    PUBLIC_URL: 'https://a.example.com',
    HOST: '0.0.0.0',
    PORT: 3000,
    LOG_LEVEL: 'info',
    LOG_FORMAT: 'json',
    TELEMETRY_DISABLED: false,
  })
})

test('booleanEnv rejects yes', () => expect(booleanEnv(false).safeParse('yes').success).toBe(false))

test('every coreBase field has a description', () => {
  for (const [k, s] of Object.entries(coreBase.shape)) expect(getEnvMeta(s)?.description, k).toBeTruthy()
})

test('coreBase coerces PORT and booleans from strings and rejects bad values', () => {
  const v = coreBase.parse({ PUBLIC_URL: 'https://a.example.com', PORT: '8080', TELEMETRY_DISABLED: 'true' })
  expect(v.PORT).toBe(8080)
  expect(v.TELEMETRY_DISABLED).toBe(true)
  expect(coreBase.safeParse({ PUBLIC_URL: 'https://a.example.com', PORT: '70000' }).success).toBe(false)
  expect(coreBase.safeParse({ PUBLIC_URL: 'https://a.example.com', PORT: '1.5' }).success).toBe(false)
  expect(coreBase.safeParse({}).success).toBe(false)
})

test('public keys and secrets are declared', () => {
  expect(getEnvMeta(coreBase.shape.PUBLIC_URL)).toMatchObject({ public: 'publicUrl', example: 'https://app.example.com' })
  expect(getEnvMeta(coreBase.shape.DEPLOYMENT_MODE)?.public).toBe('deploymentMode')
  expect(getEnvMeta(encryptionConfig.shape.SECRET_ENCRYPTION_KEYS)).toMatchObject({ secret: true })
})
