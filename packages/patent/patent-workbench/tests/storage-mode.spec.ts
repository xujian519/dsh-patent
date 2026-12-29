import { describe, expect, it } from 'vitest'
import { resolveWorkbenchStorage } from '../src/storage-mode.ts'

describe('resolveWorkbenchStorage', () => {
  it('resolves static config and device-confirmed workspace modes', () => {
    expect(resolveWorkbenchStorage({ mode: 'legacy' }, 'managed-local')).toEqual({ mode: 'legacy' })
    expect(resolveWorkbenchStorage({ mode: 'managed', workspaceRoot: '/workspace' })).toEqual({
      mode: 'managed',
      workspaceRoot: '/workspace',
    })
    expect(resolveWorkbenchStorage({ mode: 'device', workspaceRoot: '/workspace' }, 'legacy'))
      .toEqual({ mode: 'legacy' })
    expect(resolveWorkbenchStorage({ mode: 'device', workspaceRoot: '/workspace' }, 'managed-local'))
      .toEqual({ mode: 'managed', workspaceRoot: '/workspace' })
  })

  it('rejects device mode when the workspace mode was not read', () => {
    expect(() => resolveWorkbenchStorage({ mode: 'device', workspaceRoot: '/workspace' }))
      .toThrow(/工作目录模式/u)
  })
})
