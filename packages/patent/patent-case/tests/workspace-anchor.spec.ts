import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { parseCaseJson, type MatterId } from '../src/protocol.ts'
import { LocalWorkspaceAnchorStore } from '../src/workspace-anchor.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-workspace-anchor-device-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-workspace-anchor-workspace-'))
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'dsh-workspace-anchor-other-'))
  roots.push(deviceRoot, workspace, otherWorkspace)
  return { deviceRoot, workspace, otherWorkspace, store: new LocalWorkspaceAnchorStore(deviceRoot) }
}

const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const anchorFilePath = (deviceRoot: string, id: MatterId) => join(deviceRoot, 'bindings', 'workspaces', `${id}.json`)

describe('workspace anchors', () => {
  it('claims one workspace for writes and rejects another workspace', async () => {
    const { deviceRoot, workspace, otherWorkspace, store } = await rootsForTest()
    expect(await store.bind(matterId, workspace, 'read')).toBe(resolve(workspace))
    await expect(store.bind(matterId, workspace, 'read')).resolves.toBe(resolve(workspace))
    await expect(store.bind(matterId, workspace, 'require')).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })

    expect(await store.bind(matterId, workspace, 'write')).toBe(resolve(workspace))
    expect(await store.bind(matterId, workspace, 'write')).toBe(resolve(workspace))
    expect(await store.bind(matterId, workspace, 'require')).toBe(resolve(workspace))
    const anchored = parseCaseJson(await readFile(anchorFilePath(deviceRoot, matterId), 'utf8'))
    expect(anchored).toEqual({ schemaVersion: 1, matterId, workspaceRoot: resolve(workspace) })

    await expect(store.bind(matterId, otherWorkspace, 'write')).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(store.bind(matterId, otherWorkspace, 'read')).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(store.bind(matterId, otherWorkspace, 'require')).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect((await store.bind(matterId, workspace, 'read'))).toBe(resolve(workspace))
  })

  it('rejects invalid matter ids and damaged or unreadable anchors', async () => {
    const { deviceRoot, workspace, store } = await rootsForTest()
    await expect(store.bind('invalid' as MatterId, workspace, 'read')).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const path = anchorFilePath(deviceRoot, matterId)
    await mkdir(join(deviceRoot, 'bindings', 'workspaces'), { recursive: true })
    await writeFile(path, '{damaged')
    await expect(store.bind(matterId, workspace, 'read')).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await expect(store.bind(matterId, workspace, 'write')).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    await writeFile(path, JSON.stringify({ schemaVersion: 1, matterId, workspaceRoot: 'relative/path' }))
    await expect(store.bind(matterId, workspace, 'read')).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it.skipIf(process.platform === 'win32')('fails closed when the anchor path is unreadable', async () => {
    const { deviceRoot, workspace, store } = await rootsForTest()
    const path = anchorFilePath(deviceRoot, matterId)
    await mkdir(path, { recursive: true })
    await expect(store.bind(matterId, workspace, 'read')).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })
})
