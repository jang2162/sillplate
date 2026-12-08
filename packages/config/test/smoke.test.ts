import { expect, test } from 'vitest'

test('package entry loads', async () => {
  expect(await import('@sillplate/config')).toBeTypeOf('object')
})
