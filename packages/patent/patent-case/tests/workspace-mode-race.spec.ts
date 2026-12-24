import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

vi.mock('../src/immutable-file.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/immutable-file.ts')>()
  return { ...actual, publishImmutableFile: vi.fn(actual.publishImmutableFile) }
})

import { publishImmutableFile } from '../src/immutable-file.ts'
import { LocalWorkspaceModeStore } from '../src/workspace-mode.ts'

const roots: string[] = []

afterEach(async () => {
  vi.mocked(publishImmutableFile).mockReset()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('workspace mode publication races', () => {
  it('fails closed when a concurrent host publishes a record for another workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-race-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-race-device-'))
    const competitorRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-race-competitor-'))
    roots.push(workspace, deviceRoot, competitorRoot)
    const store = new LocalWorkspaceModeStore(deviceRoot)
    vi.mocked(publishImmutableFile).mockImplementationOnce(async (path) => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify({
        schemaVersion: 1,
        workspaceRoot: competitorRoot,
        mode: 'managed-local',
      }))
      return false
    })

    await expect(store.activateManagedLocal(workspace))
      .rejects.toMatchObject({
        code: 'OPERATION_OUTCOME_UNKNOWN',
        message: '案件工作目录模式记录与所选目录不一致',
      })
  })
})
