// Pins the shared atomic-writer options this package relies on: team state
// writes must never opt into the non-atomic direct-write fallback.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const writeFileAtomic = vi.fn(async () => {})
vi.mock('@deepseek-ai/dsh-atomic-write', () => ({ writeFileAtomic }))

const { atomicWriteText } = await import('../src/team-lock.ts')

describe('atomicWriteText', () => {
  beforeEach(() => {
    writeFileAtomic.mockClear()
  })

  it('keeps the direct-write fallback disabled and creates no parent directories', async () => {
    await atomicWriteText('/tmp/team.json', '{"ok":true}')
    expect(writeFileAtomic).toHaveBeenCalledWith('/tmp/team.json', '{"ok":true}', {
      mode: 0o644,
      createParentDirectories: false,
      directWriteFallback: false,
    })
  })
})
