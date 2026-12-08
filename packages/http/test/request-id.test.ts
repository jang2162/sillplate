import { describe, expect, it } from 'vitest'
import { resolveRequestId } from '../src/index.ts'

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('resolveRequestId', () => {
  it('keeps valid id', () => {
    expect(resolveRequestId('abc-123_DEF.x')).toBe('abc-123_DEF.x')
  })

  it('generates UUIDv7 when missing', () => {
    expect(resolveRequestId(undefined)).toMatch(UUID_V7)
  })

  it('rejects malformed request id', () => {
    for (const bad of ['a'.repeat(200), 'x\ny', 'has space', '']) {
      const id = resolveRequestId(bad)
      expect(id).toMatch(UUID_V7)
      expect(id).not.toBe(bad)
    }
  })
})
