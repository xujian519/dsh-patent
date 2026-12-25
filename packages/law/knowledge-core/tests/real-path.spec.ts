import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveRealPath } from '@deepseek-ai/dsh-knowledge-core'

const created: string[] = []

/** A fresh real directory under the platform temp root, removed after the test. */
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveRealPath', () => {
  it('returns the real path of an existing file', () => {
    const root = tempDir('dsh-realpath-')
    const file = join(root, 'theme.json')
    writeFileSync(file, '{}')
    expect(resolveRealPath(file)).toBe(join(resolveRealPath(root), 'theme.json'))
  })

  it('keeps missing trailing segments while normalizing the existing ancestor', () => {
    const root = tempDir('dsh-realpath-')
    expect(resolveRealPath(join(root, 'a/b/c'))).toBe(join(resolveRealPath(root), 'a/b/c'))
  })

  it('resolves an existing symlink at the path itself to its target', () => {
    const root = tempDir('dsh-realpath-')
    const target = tempDir('dsh-realpath-target-')
    symlinkSync(target, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(resolveRealPath(join(root, 'link'))).toBe(resolveRealPath(target))
  })

  it('folds case variants on case-insensitive filesystems to the on-disk spelling', () => {
    const root = tempDir('dsh-realpath-')
    writeFileSync(join(root, 'knowledge.db'), 'x')
    writeFileSync(join(root, 'case-probe.txt'), 'x')
    if (!existsSync(join(root, 'CASE-PROBE.TXT'))) return
    expect(resolveRealPath(join(root, 'KNOWLEDGE.DB'))).toBe(join(resolveRealPath(root), 'knowledge.db'))
  })
})
