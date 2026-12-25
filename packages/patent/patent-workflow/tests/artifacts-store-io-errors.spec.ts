import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createArtifactStore, type ArtifactName } from '@deepseek-ai/dsh-patent-workflow/artifacts'

// 确定性注入 realpath/lstat 异常，覆盖受限制品存储的不可达路径与文件系统错误传播。
const io = vi.hoisted(() => ({
  realpathAllError: undefined as Error | undefined,
  realpathErrors: new Map<string, unknown>(),
  lstatErrors: new Map<string, unknown>(),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    realpath: vi.fn(async (path: string) => {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 注入的失败值是测试构造的 Error
      if (io.realpathAllError !== undefined) return Promise.reject(io.realpathAllError)
      const failure = io.realpathErrors.get(path)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 注入的失败值是测试构造的 Error
      if (failure !== undefined) return Promise.reject(failure)
      return actual.realpath(path)
    }),
    lstat: vi.fn(async (path: string) => {
      const failure = io.lstatErrors.get(path)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 注入的失败值是测试构造的 Error
      if (failure !== undefined) return Promise.reject(failure)
      return actual.lstat(path)
    }),
  }
})

const roots: string[] = []

afterEach(async () => {
  io.realpathAllError = undefined
  io.realpathErrors.clear()
  io.lstatErrors.clear()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function makeAliasedRoot(): Promise<{ realRoot: string; caseDir: string }> {
  const container = await mkdtemp(join(tmpdir(), 'dsh-artifact-io-'))
  roots.push(container)
  const realRoot = join(container, 'real-root')
  const aliasRoot = join(container, 'alias-root')
  await mkdir(realRoot)
  await symlink(realRoot, aliasRoot, 'dir')
  return { realRoot, caseDir: join(aliasRoot, 'case-a') }
}

function write(name: ArtifactName = 'claims_draft', text = '权利要求 1') {
  return {
    name,
    text,
    stageId: 'draft_claims',
    manifestId: 'patent_disclosure_v1',
    runId: 'case__patent_disclosure_v1',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('confined artifact store filesystem failures', () => {
  it('propagates an unexpected realpath failure', async () => {
    const { realRoot, caseDir } = await makeAliasedRoot()
    const failure = Object.assign(new Error('模拟 realpath 无权限'), { code: 'EACCES' })
    io.realpathErrors.set(caseDir, failure)
    const store = createArtifactStore(realRoot)

    await expect(store.putArtifact(caseDir, write())).rejects.toBe(failure)
  })

  it('treats ENOTDIR as a missing realpath component', async () => {
    const { realRoot, caseDir } = await makeAliasedRoot()
    io.realpathErrors.set(caseDir, Object.assign(new Error('模拟路径组件不是目录'), { code: 'ENOTDIR' }))
    const store = createArtifactStore(realRoot)

    const meta = await store.putArtifact(caseDir, write())
    expect(meta.name).toBe('claims_draft')
    expect((await store.getArtifact(caseDir, meta.ref)).text).toBe('权利要求 1')
  })

  it('falls back to the resolved path when realpath reports every component missing', async () => {
    const { realRoot, caseDir } = await makeAliasedRoot()
    io.realpathAllError = Object.assign(new Error('模拟 realpath 全部缺失'), { code: 'ENOENT' })
    const store = createArtifactStore(realRoot)

    const meta = await store.putArtifact(caseDir, write())
    expect(meta.ref).toMatch(/^claims_draft@[0-9a-f]{12}$/)
  })

  it('propagates a non-ENOENT lstat failure', async () => {
    const { realRoot, caseDir } = await makeAliasedRoot()
    await mkdir(caseDir, { recursive: true })
    const failure = Object.assign(new Error('模拟 lstat 无权限'), { code: 'EACCES' })
    io.lstatErrors.set(resolve(caseDir), failure)
    const store = createArtifactStore(realRoot)

    await expect(store.listArtifacts(caseDir)).rejects.toBe(failure)
  })

  it('records recoveredFromRun when supplied', async () => {
    const { realRoot, caseDir } = await makeAliasedRoot()
    const store = createArtifactStore(realRoot)

    const meta = await store.putArtifact(caseDir, { ...write(), recoveredFromRun: 'source-run' })
    expect(meta.recoveredFromRun).toBe('source-run')
  })
})
