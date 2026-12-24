import type * as NodeFs from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ alwaysMissing: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    existsSync(path: NodeFs.PathLike) {
      return state.alwaysMissing ? false : actual.existsSync(path)
    },
  }
})

import { resolveWorkspaceRoot, workspaceIdentityKey } from '../src/workspace-identity.ts'

describe('resolveWorkspaceRoot', () => {
  it('fails instead of looping when no existing ancestor precedes the filesystem root', () => {
    state.alwaysMissing = true
    try {
      expect(() => resolveWorkspaceRoot('/missing/root/path')).toThrow(/上溯到文件系统根/)
    } finally {
      state.alwaysMissing = false
    }
  })

  it('resolves an existing directory and appends a missing tail below it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-workspace-identity-'))
    try {
      const physical = await realpath(dir)
      expect(resolveWorkspaceRoot(dir)).toBe(physical)
      expect(resolveWorkspaceRoot(join(dir, 'nested', 'missing'))).toBe(join(physical, 'nested', 'missing'))
      expect(workspaceIdentityKey(join(dir, 'nested', 'missing'), 'win32'))
        .toBe(join(physical, 'nested', 'missing').toLowerCase())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
