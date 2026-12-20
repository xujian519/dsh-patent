import { afterEach, describe, expect, it } from 'vitest'
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  scanLegacyWorkspace,
  scanLegacyWorkspaces,
  type AdoptionCandidatePreview,
  type AdoptionScanResult,
} from '../src/index.ts'

const roots: string[] = []
const writablePaths: string[] = []

afterEach(async () => {
  for (const path of writablePaths.splice(0).reverse()) {
    try {
      await chmod(path, 0o700)
    } catch (_restoreFailed) {
      // Some temporary fixtures may already be removed; cleanup below ignores failures.
    }
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tempRoot(prefix = 'dsh-case-adoption-'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function put(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function snapshot(root: string): Promise<string[]> {
  const entries: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isSymbolicLink()) entries.push(`link:${relativePath}`)
      else if (entry.isDirectory()) {
        entries.push(`dir:${relativePath}`)
        await walk(join(current, entry.name), relativePath)
      } else {
        const bytes = await readFile(join(current, entry.name))
        entries.push(`file:${relativePath}:${bytes.byteLength}:${bytes.toString('base64')}`)
      }
    }
  }
  await walk(root, '')
  return entries
}

function candidateOf(result: AdoptionScanResult, index: number): AdoptionCandidatePreview {
  const candidate = result.preview[index]
  if (candidate === undefined) throw new Error(`missing preview candidate ${String(index)}`)
  return candidate
}

async function createWorkspaceFixture(): Promise<{ workspace: string; claims: string; aLog: string }> {
  const workspace = await tempRoot('dsh-case-adoption-workspace-')
  const claims = 'claims-body\n'
  const claimsCopyAbsolute = join(workspace, 'CaseA', '04-撰写', 'claims-copy.md')
  const aLog = [
    '# CaseA log',
    '- 2026-12-20T10:00:00+08:00 | UTC 2026-12-20T02:00:00.000Z | 撰写 | 产物 04-撰写/claims.md、04-撰写/missing.md | 取代 04-撰写/old.md | 张三 | 修改',
    '- 2024-01-01 | 撰写 | 产物：04-撰写/claims-copy.md | 取代：04-撰写/missing-superseded.docx',
    `- 修订 | 产物 ${claimsCopyAbsolute} | 取代 ../outside.md`,
    '- 修订 | 产物 04-撰写/claims-copy.md | 取代 04-撰写/claims.md',
    '- 撰写 https://example.com/a.pdf notes',
    '普通说明文字',
  ].join('\n')
  await put(workspace, 'CaseA/_matter-log.md', aLog)
  await put(workspace, 'CaseA/artifacts/index.json', JSON.stringify({
    version: 1,
    artifacts: [
      { name: 'claims_draft', ref: 'claims_draft@aaaaaaaaaaaa', digest: 'aaaa' },
      { name: 'drawing_artifact', ref: 'drawing_artifact@bbbbbbbbbbbb', digest: 'bbbb' },
    ],
  }))
  await put(workspace, 'CaseA/artifacts/claims_draft@aaaaaaaaaaaa.md', 'artifact-draft')
  await put(workspace, 'CaseA/artifacts/drawing_artifact@bbbbbbbbbbbb.json', '{"drawing":true}')
  await put(workspace, 'CaseA/00-交底书/input.docx', 'input-doc')
  await put(workspace, 'CaseA/01-检索/检索报告.pdf', 'search-report')
  await put(workspace, 'CaseA/01-检索/prior-art.pdf', 'prior-art')
  await put(workspace, 'CaseA/03-分析/analysis.md', 'analysis')
  await put(workspace, 'CaseA/04-撰写/claims.md', claims)
  await put(workspace, 'CaseA/04-撰写/claims-copy.md', claims)
  await put(workspace, 'CaseA/04-撰写/figure.svg', '<svg/>')
  await put(workspace, 'CaseA/04-撰写/附图/drawing.png', 'pngdata')
  await put(workspace, 'CaseA/05-答复/response.pdf', 'response')
  await put(workspace, 'CaseA/workflow-runs/run.json', '{"run":1}')
  await put(workspace, 'CaseA/.secret', 'hidden')
  await put(workspace, 'CaseA/.DS_Store', 'system')
  await put(workspace, 'CaseA/draft.tmp', 'temporary')
  await put(workspace, 'CaseA/~$claims.docx', 'office-lock')
  await put(workspace, 'CaseA/node_modules/pkg/index.js', 'module')
  await put(workspace, 'CaseA/node_modules/sub/extra.js', 'extra-module')
  await put(workspace, 'CaseA/build/out.txt', 'built')
  await put(workspace, 'CaseA/备份/old.md', 'backup')
  await put(workspace, 'CaseA/99-临时文件夹/tmp.md', 'temp')
  await put(workspace, 'CaseA/_patent-case/secret.txt', 'active')
  await symlink(join(workspace, 'CaseA', '04-撰写', 'claims.md'), join(workspace, 'CaseA', 'link.md'))
  await symlink(join(workspace, 'CaseA', 'node_modules', 'pkg', 'index.js'), join(workspace, 'CaseA', 'node_modules', 'linked.js'))

  await put(workspace, 'CaseB/_matter-log.md', '- 2024-01-01 | 撰写 | 产物：04-撰写/spec.docx；04-撰写/missing.docx | 取代：old.docx\n')
  await put(workspace, 'CaseB/04-审查意见/notice.pdf', 'notice')
  await put(workspace, 'CaseB/05-答复/response.docx', 'response-doc')
  await put(workspace, 'CaseB/04-撰写/spec.docx', 'spec-doc')
  await put(workspace, 'CaseB/shared.docx', 'shared-doc')
  await put(workspace, 'CaseB/nested/Child/_matter-log.md', '# Child\n')
  await put(workspace, 'CaseB/nested/Child/04-撰写/child.md', 'child-draft')

  await put(workspace, 'CaseC/workbench-case.json', '{"schemaVersion":1,"caseId":"legacy"}')
  await put(workspace, 'CaseC/figure-sources/a.svg', '<svg>same</svg>')
  await put(workspace, 'CaseC/figure-sources/b.svg', '<svg>same</svg>')
  await put(workspace, 'CaseC/artifacts/index.json', '{broken')

  await put(workspace, 'CaseF/workbench-case.json', '{"schemaVersion":1,"caseId":"fig-only"}')
  await put(workspace, 'CaseF/notes.txt', 'figure-notes')
  await put(workspace, 'CaseF/empty.bin', '')

  await mkdir(join(workspace, 'EmptyCase', 'artifacts'), { recursive: true })

  await put(workspace, 'misc.txt', claims)
  await put(workspace, 'unassigned/04-撰写/draft.md', 'unassigned-draft')
  await put(workspace, '.hidden/ignored.txt', 'hidden-dir')
  await put(workspace, 'data/cases/ignored.txt', 'top-level-data')
  return { workspace, claims, aLog }
}

describe('legacy case adoption scan', () => {
  it('produces a path-free, deterministic, reconciled preview without modifying the source', async () => {
    const { workspace, claims, aLog } = await createWorkspaceFixture()
    const before = await snapshot(workspace)

    const result = await scanLegacyWorkspace(workspace)
    expect(result.validation).toEqual({ passed: true, failures: [] })
    expect(await snapshot(workspace)).toEqual(before)
    expect(result.scannedRoots).toBe(1)
    expect(result.candidateCount).toBe(6)
    expect(result.preview.map(candidate => candidate.areaKind)).toEqual([
      'authored-work',
      'authored-work',
      'authored-work',
      'figure-workbench',
      'figure-workbench',
      'generic',
    ])
    for (const candidate of result.preview) {
      expect(candidate.previewId).toMatch(/^preview_[0-9a-f]{16}$/)
      expect(candidate.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(candidate.matterId).toBeNull()
      expect(candidate.requiresUserConfirmation).toBe(true)
      expect(candidate.projectHints.reduce((sum, hint) => sum + hint.files, 0)).toBe(candidate.files)
      expect(candidate.projectHints.reduce((sum, hint) => sum + hint.bytes, 0)).toBe(candidate.bytes)
    }

    const caseA = candidateOf(result, 0)
    expect(caseA.files).toBeGreaterThan(0)
    expect(caseA.duplicateFiles).toBe(1)
    expect(caseA.duplicateBytes).toBe(Buffer.byteLength(claims))
    expect(caseA.uniqueFiles).toBe(caseA.files - 1)
    expect(caseA.contentRoles).toMatchObject({
      'received-original': { files: 2 },
      draft: { files: 4 },
      analysis: { files: 2 },
      figure: { files: 3 },
      'workflow-record': { files: 3 },
    })
    expect(caseA.projectHints.map(hint => hint.kind).sort()).toEqual([
      'application-drafting',
      'office-action-response',
      'shared',
    ])
    expect(caseA.matterLog).toEqual({
      logs: 1,
      bytes: Buffer.byteLength(aLog),
      structuredEntries: 1,
      legacyEntries: 4,
      unparsedLines: 1,
      unreadable: false,
    })
    expect(caseA.artifactRefs).toEqual({ total: 5, found: 4, missing: 1 })
    expect(caseA.supersedeRefs).toEqual({ total: 4, found: 1, missing: 3 })
    expect(caseA.legacyArtifactIndex).toEqual({ files: 1, entries: 2, malformed: 0 })
    expect(caseA.workflowRunFiles).toBe(1)
    expect(caseA.hasWorkbenchManifest).toBe(false)

    const caseB = candidateOf(result, 1)
    const child = candidateOf(result, 2)
    expect(caseB.childCandidateIds).toEqual([child.previewId])
    expect(caseB.files).toBe(5)
    expect(caseB.projectHints.map(hint => hint.kind).sort()).toEqual([
      'application-drafting',
      'office-action-response',
      'office-action-response',
      'shared',
    ])
    expect(caseB.matterLog.legacyEntries).toBe(1)
    expect(caseB.artifactRefs).toEqual({ total: 2, found: 1, missing: 1 })
    expect(caseB.supersedeRefs).toEqual({ total: 1, found: 0, missing: 1 })

    const caseC = candidateOf(result, 3)
    expect(caseC.areaKind).toBe('figure-workbench')
    expect(caseC.hasWorkbenchManifest).toBe(true)
    expect(caseC.legacyArtifactIndex).toEqual({ files: 1, entries: 0, malformed: 1 })
    expect(caseC.duplicateFiles).toBe(1)
    expect(caseC.projectHints.map(hint => hint.kind)).toEqual(['figure-workbench', 'figure-workbench'])
    expect(new Set(caseC.projectHints.map(hint => hint.previewId)).size).toBe(2)

    const manifestOnly = candidateOf(result, 4)
    expect(manifestOnly.projectHints.map(hint => hint.kind)).toEqual(['figure-workbench'])
    expect(manifestOnly.files).toBe(3)

    const emptyCase = candidateOf(result, 5)
    expect(emptyCase.files).toBe(0)
    expect(emptyCase.projectHints).toEqual([])
    expect(emptyCase.fingerprint).toBe('sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')

    expect(result.unassigned.files).toBe(2)
    expect(result.unassigned.contentRoles['received-original'].files).toBe(0)
    expect(result.unassigned.contentRoles.draft.files).toBe(1)
    expect(result.unassigned.contentRoles.unknown.files).toBe(1)
    expect(result.space.includedFiles).toBe(result.preview.reduce((sum, item) => sum + item.files, 0) + result.unassigned.files)
    expect(result.space.crossCaseDuplicateBytes).toBeGreaterThan(0)
    expect(result.exclusions.reasons).toMatchObject({
      hidden: { directories: 1, files: 2 },
      'program-environment': { directories: 5, files: 4 },
      cache: { directories: 1, files: 1 },
      backup: { directories: 1, files: 1 },
      temporary: { directories: 1, files: 3 },
      'active-case-package': { directories: 1, files: 1 },
      'system-file': { files: 1 },
      symlink: { files: 1 },
    })

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain(workspace)
    expect(serialized).not.toContain('CaseA')
    expect(serialized).not.toContain('claims.md')
    expect(await scanLegacyWorkspace(workspace)).toEqual(result)
  })

  it('keeps preview ids stable when a sibling is added and changes them when candidate content changes', async () => {
    const workspace = await tempRoot()
    await put(workspace, 'First/_matter-log.md', '# First\n')
    await put(workspace, 'First/draft.md', 'first-content')
    const before = await scanLegacyWorkspace(workspace)
    const firstBefore = candidateOf(before, 0)

    await put(workspace, 'Second/_matter-log.md', '# Second\n')
    await put(workspace, 'Second/other.md', 'second-content')
    const withSibling = await scanLegacyWorkspace(workspace)
    expect(candidateOf(withSibling, 0).previewId).toBe(firstBefore.previewId)
    expect(candidateOf(withSibling, 1).previewId).not.toBe(firstBefore.previewId)

    await put(workspace, 'First/draft.md', 'first-content-changed')
    const changed = await scanLegacyWorkspace(workspace)
    const firstChanged = candidateOf(changed, 0)
    expect(firstChanged.fingerprint).not.toBe(firstBefore.fingerprint)
    expect(firstChanged.previewId).not.toBe(firstBefore.previewId)
    expect(candidateOf(changed, 1).previewId).toBe(candidateOf(withSibling, 1).previewId)
  })

  it('derives different preview ids for identical content under another root', async () => {
    const firstRoot = await tempRoot()
    await put(firstRoot, 'Same/_matter-log.md', '# Same\n')
    await put(firstRoot, 'Same/draft.md', 'same-content')
    const secondRoot = await tempRoot()
    await cp(firstRoot, secondRoot, { recursive: true })
    const first = await scanLegacyWorkspace(firstRoot)
    const second = await scanLegacyWorkspace(secondRoot)
    expect(candidateOf(first, 0).fingerprint).toBe(candidateOf(second, 0).fingerprint)
    expect(candidateOf(first, 0).previewId).not.toBe(candidateOf(second, 0).previewId)
  })

  it('treats an explicitly scanned case directory as the candidate root', async () => {
    const caseRoot = await tempRoot()
    await put(caseRoot, '_matter-log.md', '- 撰写 | 产物 draft.md\n')
    await put(caseRoot, 'artifacts/index.json', JSON.stringify({ artifacts: [{ ref: 'claims_draft@abc' }] }))
    await put(caseRoot, 'draft.md', 'draft-content')
    const result = await scanLegacyWorkspace(caseRoot)
    expect(result.validation.passed).toBe(true)
    expect(result.candidateCount).toBe(1)
    const candidate = candidateOf(result, 0)
    expect(candidate.files).toBe(3)
    expect(candidate.artifactRefs).toEqual({ total: 1, found: 1, missing: 0 })
    expect(candidate.legacyArtifactIndex).toEqual({ files: 1, entries: 1, malformed: 0 })
    expect(candidate.projectHints.map(hint => hint.kind)).toEqual(['shared'])
  })

  it('recognizes a single standard case root without marker files and groups project hints by path', async () => {
    const fallbackRoot = await tempRoot()
    await put(fallbackRoot, '04-撰写/draft.md', 'draft-only')
    const fallback = await scanLegacyWorkspace(fallbackRoot)
    expect(fallback.validation.passed).toBe(true)
    expect(fallback.candidateCount).toBe(1)
    expect(candidateOf(fallback, 0).projectHints.map(hint => hint.kind)).toEqual(['application-drafting'])
    expect(candidateOf(fallback, 0).files).toBe(1)

    const unmarkedRoot = await tempRoot()
    await put(unmarkedRoot, 'notes.txt', 'unassigned-only')
    const unmarked = await scanLegacyWorkspace(unmarkedRoot)
    expect(unmarked.candidateCount).toBe(0)
    expect(unmarked.unassigned.files).toBe(1)
    expect(unmarked.validation.passed).toBe(true)

    const projectRoot = await tempRoot()
    await put(projectRoot, '04-审查意见/OneCase/_matter-log.md', '# OA\n')
    await put(projectRoot, '04-审查意见/OneCase/notice.pdf', 'notice')
    await put(projectRoot, '02-复审无效/TwoCase/_matter-log.md', '# Reexam\n')
    const projected = await scanLegacyWorkspace(projectRoot)
    expect(projected.validation.passed).toBe(true)
    expect(projected.preview.map(candidate => candidate.areaKind)).toEqual(['reexamination-or-invalidation', 'office-action'])
    expect(candidateOf(projected, 0).projectHints.map(hint => hint.kind)).toEqual(['reexamination-or-invalidation'])
    expect(candidateOf(projected, 1).projectHints.map(hint => hint.kind)).toEqual(['office-action-response'])
  })

  it('reports multiple direct nested child candidates and merges multiple roots', async () => {
    const parentRoot = await tempRoot()
    await put(parentRoot, 'Parent/_matter-log.md', '# Parent\n')
    await put(parentRoot, 'Parent/one/_matter-log.md', '# One\n')
    await put(parentRoot, 'Parent/one/a.md', 'one')
    await put(parentRoot, 'Parent/two/_matter-log.md', '# Two\n')
    await put(parentRoot, 'Parent/two/b.md', 'two')
    const nested = await scanLegacyWorkspace(parentRoot)
    const parent = candidateOf(nested, 0)
    expect(parent.childCandidateIds).toHaveLength(2)
    expect(nested.validation.passed).toBe(true)

    const otherRoot = await tempRoot()
    await put(otherRoot, 'Other/_matter-log.md', '# Other\n')
    await put(otherRoot, 'Other/file.md', 'other')
    const merged = await scanLegacyWorkspaces([parentRoot, otherRoot])
    expect(merged.scannedRoots).toBe(2)
    expect(merged.candidateCount).toBe(4)
    expect(merged.validation.passed).toBe(true)
    const deduplicated = await scanLegacyWorkspaces([parentRoot, parentRoot])
    expect(deduplicated.scannedRoots).toBe(1)
    expect(deduplicated).toEqual(await scanLegacyWorkspace(parentRoot))
  })

  it('supports a non-aborted signal and rejects invalid roots and cancelled scans', async () => {
    const workspace = await tempRoot()
    await put(workspace, 'notes.txt', 'note')
    const controller = new AbortController()
    const result = await scanLegacyWorkspace(workspace, { signal: controller.signal })
    expect(result.validation.passed).toBe(true)
    controller.abort()
    await expect(scanLegacyWorkspace(workspace, { signal: controller.signal }))
      .rejects.toMatchObject({ code: 'SCAN_ABORTED' })
    await expect(scanLegacyWorkspaces([])).rejects.toMatchObject({ code: 'INVALID_OPTIONS' })
    await expect(scanLegacyWorkspace('   ')).rejects.toMatchObject({ code: 'ROOT_INVALID' })
    await expect(scanLegacyWorkspace(join(workspace, 'missing-root')))
      .rejects.toMatchObject({ code: 'ROOT_NOT_FOUND' })
    const fileRoot = join(workspace, 'file-root.txt')
    await writeFile(fileRoot, 'not a directory')
    await expect(scanLegacyWorkspace(fileRoot)).rejects.toMatchObject({ code: 'ROOT_NOT_DIRECTORY' })
  })

  it.skipIf(process.platform === 'win32')('fails closed on unreadable roots, nested directories, logs, indexes, and files', async () => {
    const unreadableRoot = await tempRoot()
    const nestedRoot = join(unreadableRoot, 'child')
    await mkdir(nestedRoot)
    await chmod(unreadableRoot, 0o000)
    writablePaths.push(unreadableRoot)
    await expect(scanLegacyWorkspace(nestedRoot)).rejects.toMatchObject({ code: 'ROOT_UNREADABLE' })

    const unlockedRoot = await tempRoot()
    await mkdir(unlockedRoot, { recursive: true })
    await chmod(unlockedRoot, 0o000)
    writablePaths.push(unlockedRoot)
    await expect(scanLegacyWorkspace(unlockedRoot)).rejects.toMatchObject({ code: 'ROOT_UNREADABLE' })

    const fixtureRoot = await tempRoot()
    await put(fixtureRoot, 'Case/_matter-log.md', '# log\n')
    await put(fixtureRoot, 'Case/artifacts/index.json', '{"artifacts":[]}')
    await put(fixtureRoot, 'Case/secret.txt', 'secret')
    await mkdir(join(fixtureRoot, 'Case', 'locked'), { recursive: true })
    await mkdir(join(fixtureRoot, 'Case', 'node_modules'), { recursive: true })
    for (const path of [
      join(fixtureRoot, 'Case', '_matter-log.md'),
      join(fixtureRoot, 'Case', 'artifacts', 'index.json'),
      join(fixtureRoot, 'Case', 'secret.txt'),
      join(fixtureRoot, 'Case', 'locked'),
      join(fixtureRoot, 'Case', 'node_modules'),
    ]) {
      await chmod(path, 0o000)
      writablePaths.push(path)
    }
    const scanned = await scanLegacyWorkspace(fixtureRoot)
    expect(scanned.validation.passed).toBe(true)
    expect(scanned.candidateCount).toBe(1)
    const candidate = candidateOf(scanned, 0)
    expect(candidate.matterLog.unreadable).toBe(true)
    expect(candidate.matterLog.logs).toBe(1)
    expect(candidate.legacyArtifactIndex).toEqual({ files: 1, entries: 0, malformed: 1 })
    expect(scanned.exclusions.reasons.unreadable).toEqual({ directories: 1, files: 3, bytes: 0 })
    expect(scanned.exclusions.reasons['program-environment']).toEqual({ directories: 1, files: 0, bytes: 0 })
  })

  it.skipIf(process.platform === 'win32')('excludes special socket entries without blocking the scan', async () => {
    const root = await tempRoot()
    await put(root, 'Case/_matter-log.md', '# case\n')
    const socketPath = join(root, 'Case', 'control.sock')
    const server = createServer()
    await new Promise<void>((resolveReady, rejectReady) => {
      server.once('error', rejectReady)
      server.listen(socketPath, resolveReady)
    })
    try {
      const scanned = await scanLegacyWorkspace(root)
      expect(scanned.exclusions.reasons.unreadable).toEqual({ directories: 0, files: 1, bytes: 0 })
      expect(candidateOf(scanned, 0).files).toBe(1)
    } finally {
      await new Promise<void>((resolveClosed) => {
        server.close(() => {
          resolveClosed()
        })
      })
    }
  })
})
