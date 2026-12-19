import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveProjectionModelSources } from '../src/figure/pdir/projection-sources.ts'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-projection-sources-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      chmodSync(join(dir, 'locked.step'), 0o644)
    } catch (_cleanupFailed) {
      // File may not exist for this test; cleanup continues.
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('projection model sources', () => {
  it('returns empty sources for non-projection or malformed inputs and lets compile diagnose them', async () => {
    const dir = tempDir()
    const cases: Record<string, unknown>[] = [
      {},
      { figure_type: 'circuit' },
      { model_path: '/a.step', model_paths: ['/b.step'] },
      { model_path: '' },
      { model_path: 3 },
      { model_paths: 'not-array' },
      { model_paths: ['/a.step', 3] },
      { model_paths: ['/a.step', '  '] },
      { model_paths: [] },
    ]
    for (const input of cases) {
      await expect(resolveProjectionModelSources(input as never, dir, 'test')).resolves.toEqual({
        resolvedPaths: [],
        sources: [],
      })
    }
  })

  it('resolves single and multi model paths, hashes bytes and maps media types', async () => {
    const dir = tempDir()
    const step = join(dir, 'part.step')
    const iges = join(dir, 'part.igs')
    const brep = join(dir, 'part.brep')
    writeFileSync(step, 'step-bytes')
    writeFileSync(iges, 'iges-bytes')
    writeFileSync(brep, 'brep-bytes')
    const single = await resolveProjectionModelSources({ model_path: 'part.step' }, dir, 'test')
    expect(single.resolvedPaths).toEqual([step])
    expect(single.sources).toHaveLength(1)
    expect(single.sources[0]).toMatchObject({ ref: 'part.step', mediaType: 'model/step' })
    expect(single.sources[0]?.sha256).toMatch(/^[0-9a-f]{64}$/u)
    const multi = await resolveProjectionModelSources({
      model_paths: ['part.igs', 'part.brep'],
    }, dir, 'test')
    expect(multi.resolvedPaths).toEqual([iges, brep])
    expect(multi.sources.map(source => source.mediaType)).toEqual(['model/iges', 'application/octet-stream'])
    expect(multi.sources.map(source => source.ref)).toEqual(['part.igs', 'part.brep'])
  })

  it('rejects missing, non-file, unsupported and unreadable model paths with tool errors', async () => {
    const dir = tempDir()
    const folder = join(dir, 'folder')
    mkdirSync(folder)
    const badExt = join(dir, 'part.txt')
    writeFileSync(badExt, 'x')
    await expect(resolveProjectionModelSources({ model_path: 'missing.step' }, dir, 'test'))
      .rejects.toMatchObject({ code: 'file_not_found' })
    await expect(resolveProjectionModelSources({ model_paths: ['folder'] }, dir, 'test'))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(resolveProjectionModelSources({ model_path: 'part.txt' }, dir, 'test'))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })

    const locked = join(dir, 'locked.step')
    writeFileSync(locked, 'secret')
    chmodSync(locked, 0o000)
    await expect(resolveProjectionModelSources({ model_path: 'locked.step' }, dir, 'test'))
      .rejects.toMatchObject({ code: 'file_not_found' })
  })
})
