import type * as NodeFs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const failure = vi.hoisted(() => ({ value: undefined as string | undefined }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readdirSync(path: NodeFs.PathLike) {
      if (failure.value !== undefined) throw failure.value
      return actual.readdirSync(path)
    },
  }
})

import { loadLawBaselines } from '../src/baseline.ts'

describe('loading a law index when the directory read throws a non-Error', () => {
  it('reports the thrown value beside the path', () => {
    failure.value = 'disk offline'
    try {
      expect(() => loadLawBaselines('/virtual/law'))
        .toThrow('法条索引目录不可读：/virtual/law（disk offline）')
    } finally {
      failure.value = undefined
    }
  })
})
