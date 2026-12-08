/**
 * A package missing its shipped case-anchor asset must report no path rather
 * than throw at resolution time — the owning service turns the absent path
 * into a fail-loud install error at the first query.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: () => false }
})

import { resolveCaseAnchorAssetPath } from '../src/case-anchors/index.ts'

describe('resolveCaseAnchorAssetPath', () => {
  it('returns undefined when no candidate exists', () => {
    expect(resolveCaseAnchorAssetPath()).toBeUndefined()
  })
})
