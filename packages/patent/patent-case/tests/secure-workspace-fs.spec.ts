import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishWorkspaceFile, readWorkspaceFile } from '../src/secure-workspace-fs.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    try { await chmod(root, 0o700) } catch (_error) { /* some roots are files or missing */ }
    await rm(root, { recursive: true, force: true })
  }
})

async function dirs(): Promise<{ workspace: string; outside: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-secure-fs-ws-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-secure-fs-out-'))
  roots.push(workspace, outside)
  return { workspace, outside }
}

describe('secure workspace file descriptors', () => {
  it('creates nested directories and publishes/read files through directory descriptors', async () => {
    const { workspace } = await dirs()
    const bytes = Buffer.from('claims-v2')
    const outcome = await publishWorkspaceFile(workspace, 'nested/dir/a.md', bytes)
    expect(outcome.written).toBe(true)
    expect(await readFile(join(workspace, 'nested/dir/a.md'))).toEqual(bytes)
    const snapshot = await readWorkspaceFile(workspace, 'nested/dir/a.md')
    expect(Buffer.from(snapshot.bytes)).toEqual(bytes)
    expect(snapshot.fileIdentity.inode).not.toBe('0')
  })

  it('returns the existing snapshot without replacing an existing regular file', async () => {
    const { workspace } = await dirs()
    await writeFile(join(workspace, 'a.md'), 'existing')
    const outcome = await publishWorkspaceFile(workspace, 'a.md', Buffer.from('new'))
    expect(outcome.written).toBe(false)
    if (outcome.written) throw new Error('expected existing')
    expect(Buffer.from(outcome.snapshot?.bytes ?? [])).toEqual(Buffer.from('existing'))
    expect(await readFile(join(workspace, 'a.md'), 'utf8')).toBe('existing')
  })

  it('reports an existing non-file target without a snapshot and rejects reading it as a file', async () => {
    const { workspace } = await dirs()
    await mkdir(join(workspace, 'folder'))
    const outcome = await publishWorkspaceFile(workspace, 'folder', Buffer.from('x'))
    expect(outcome).toEqual({ written: false })
    await expect(readWorkspaceFile(workspace, 'folder')).rejects.toThrow(/不是普通文件/)
  })

  it('rejects missing files and missing parent directories with ENOENT', async () => {
    const { workspace } = await dirs()
    await expect(readWorkspaceFile(workspace, 'missing.md')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readWorkspaceFile(workspace, 'missing/a.md')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a non-directory path component', async () => {
    const { workspace } = await dirs()
    await writeFile(join(workspace, 'blocked'), 'file')
    await expect(publishWorkspaceFile(workspace, 'blocked/a.md', Buffer.from('x'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    await expect(readWorkspaceFile(workspace, 'blocked/a.md')).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('rejects parent and leaf symlinks that escape the workspace for both publish and read', async () => {
    const { workspace, outside } = await dirs()
    await writeFile(join(outside, 'secret.md'), 'outside')
    await symlink(outside, join(workspace, 'parent-link'))
    await symlink(join(outside, 'secret.md'), join(workspace, 'leaf-link'))
    await expect(publishWorkspaceFile(workspace, 'parent-link/new.md', Buffer.from('x')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(readWorkspaceFile(workspace, 'parent-link/secret.md'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(publishWorkspaceFile(workspace, 'leaf-link', Buffer.from('x')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(readWorkspaceFile(workspace, 'leaf-link'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('outside')
  })

  it.skipIf(process.platform === 'win32')('surfaces non-ENOENT leaf open failures', async () => {
    const { workspace } = await dirs()
    const path = join(workspace, 'unreadable.md')
    await writeFile(path, 'data')
    await chmod(path, 0o000)
    await expect(readWorkspaceFile(workspace, 'unreadable.md')).rejects.toMatchObject({ code: 'EACCES' })
    await expect(publishWorkspaceFile(workspace, 'unreadable.md', Buffer.from('x'))).rejects.toMatchObject({ code: 'EACCES' })
  })
})
