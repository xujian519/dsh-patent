import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readConfirmedFile } from '../src/adoption-files.ts'
import { scanLegacyWorkspacesDetailed, type AdoptedFile } from '../src/scan.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(): Promise<{ root: string; input: AdoptedFile; empty: AdoptedFile }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-adoption-files-'))
  roots.push(root)
  for (const [relativePath, content] of [
    ['CaseA/_matter-log.md', '# log\n'],
    ['CaseA/00-交底书/input.txt', 'disclosure'],
    ['CaseA/00-交底书/empty.bin', ''],
  ] as const) {
    const path = join(root, relativePath)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  const scan = await scanLegacyWorkspacesDetailed([root])
  const candidate = scan.candidates.find(item => item.candidateRel === 'CaseA')
  if (candidate === undefined) throw new Error('missing CaseA candidate')
  const input = candidate.files.find(file => file.candidateRelativePath === '00-交底书/input.txt')
  const empty = candidate.files.find(file => file.candidateRelativePath === '00-交底书/empty.bin')
  if (input === undefined || empty === undefined) throw new Error('missing fixture file')
  return { root, input, empty }
}

describe('confirmed legacy file verification', () => {
  it('reads exact confirmed bytes, including empty files', async () => {
    const { root, input, empty } = await fixture()
    expect(Buffer.from(await readConfirmedFile(root, input)).toString('utf8')).toBe('disclosure')
    expect((await readConfirmedFile(root, empty)).byteLength).toBe(0)
  })

  it('rejects changed byte length and changed content with the same length', async () => {
    const { root, input } = await fixture()
    const path = join(root, input.relPath)
    await writeFile(path, 'DISCLOSURE')
    await expect(readConfirmedFile(root, input)).rejects.toMatchObject({ code: 'REVISION_STALE' })
    await writeFile(path, 'disclosure!')
    await expect(readConfirmedFile(root, input)).rejects.toMatchObject({ code: 'REVISION_STALE' })
  })

  it('rejects missing files and symlink substitutions', async () => {
    const { root, input } = await fixture()
    const path = join(root, input.relPath)
    await rm(path)
    await expect(readConfirmedFile(root, input)).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const target = join(root, 'target.txt')
    await writeFile(target, 'replacement')
    await symlink(target, path)
    await expect(readConfirmedFile(root, input)).rejects.toMatchObject({ code: 'REVISION_STALE' })
  })
})
