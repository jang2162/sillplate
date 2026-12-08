import { getEnvMeta } from './meta.ts'
import type { ConfigFragment } from './fragments.ts'

export function redactValues(values: Record<string, unknown>, schema: ConfigFragment): Record<string, unknown> {
  const out: Record<string, unknown> = { ...values }
  for (const [key, field] of Object.entries(schema.shape)) {
    if (getEnvMeta(field)?.secret && key in out) out[key] = '****'
  }
  return out
}
