import type * as NodeFs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const failure = vi.hoisted(() => ({ value: undefined as string | undefined }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync(path: NodeFs.PathOrFileDescriptor, options?: BufferEncoding) {
      if (failure.value !== undefined) throw failure.value
      return actual.readFileSync(path, options)
    },
  }
})

import { loadFeeTable } from '../src/fees.ts'

describe('loading a fee index when the read throws a non-Error', () => {
  it('reports the thrown value beside the path', () => {
    failure.value = 'disk offline'
    try {
      expect(() => loadFeeTable('/virtual/fees.yaml'))
        .toThrow('费用索引不可读：/virtual/fees.yaml（disk offline）')
    } finally {
      failure.value = undefined
    }
  })
})
