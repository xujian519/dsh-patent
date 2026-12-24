import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorizeExportDestination, resolvePatentCaseConfig } from '../src/config.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('patent-case configuration', () => {
  it.skipIf(process.platform === 'win32')('accepts a filesystem root as an export root', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-config-root-'))
    roots.push(workspace)
    const config = resolvePatentCaseConfig({ workspaces: [workspace], exportRoots: ['/'] })

    expect(authorizeExportDestination(config, join(workspace, 'exported'))).toBe(
      resolveWorkspaceRoot(join(workspace, 'exported')),
    )
  })
})
