import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core'
import {
  publishCurrentPointer,
  readCurrentFigurePointer,
  readCurrentFigurePointerFile,
  readCurrentPointer,
  writeImmutableSource,
} from '../src/figure/pdir/source-store.ts'
import type { FigureSourceCurrentPointer } from '../src/figure/pdir/source-store.ts'

const CASE_ID = 'case-source' as CaseId
const FIGURE_ID = 'fig-1' as FigureId

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-source-store-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function pointer(ref: string): FigureSourceCurrentPointer {
  const sha = 'a'.repeat(64)
  return {
    version: 1,
    caseId: CASE_ID,
    figureId: FIGURE_ID,
    figureNumber: 1,
    artifactRef: ref,
    artifactDigest: 'b'.repeat(64),
    sources: {
      input: { ref: `figure-sources/${sha}.input.json`, sha256: sha },
      geometry: { ref: `figure-sources/${sha}.geometry.json`, sha256: sha },
      svg: { ref: `figure-sources/${sha}.svg`, sha256: sha },
    },
  }
}

describe('current pointer publishing', () => {
  it('publishes atomically and runs the commit action under the pointer lock', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'figure-sources', 'current', 'fig1.json')
    const refA = `drawing_artifact@${'1'.repeat(64)}`
    let commits = 0
    await publishCurrentPointer(path, pointer(refA), undefined, () => {
      commits += 1
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ artifactRef: refA })
      return Promise.resolve()
    })
    expect(commits).toBe(1)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ artifactRef: refA })
    await publishCurrentPointer(path, pointer(refA), refA, () => {
      commits += 1
      return Promise.resolve()
    })
    expect(commits).toBe(2)
  })

  it('rejects a stale baseline and preserves the winner pointer', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'figure-sources', 'current', 'fig1.json')
    const refA = `drawing_artifact@${'1'.repeat(64)}`
    const refB = `drawing_artifact@${'2'.repeat(64)}`
    await publishCurrentPointer(path, pointer(refA), undefined)
    let committed = false
    await expect(publishCurrentPointer(path, pointer(refB), undefined, () => {
      committed = true
      return Promise.resolve()
    })).rejects.toMatchObject({ code: 'file_conflict' })
    expect(committed).toBe(false)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ artifactRef: refA })
  })

  it('reports both present and missing current pointers against a declared baseline', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'figure-sources', 'current', 'fig1.json')
    const refA = `drawing_artifact@${'1'.repeat(64)}`
    const refB = `drawing_artifact@${'2'.repeat(64)}`
    const refC = `drawing_artifact@${'3'.repeat(64)}`
    await publishCurrentPointer(path, pointer(refA), undefined)
    await expect(publishCurrentPointer(path, pointer(refC), refB))
      .rejects.toMatchObject({ code: 'file_conflict' })
    const absentPath = join(dir, 'figure-sources', 'current', 'absent.json')
    await expect(publishCurrentPointer(absentPath, pointer(refC), refB))
      .rejects.toMatchObject({ code: 'file_conflict' })
  })

  it('reads pointers by figure and rejects identity or shape mismatches', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'figure-sources', 'current', 'fig1.json')
    expect(await readCurrentFigurePointer(dir, 1)).toBeUndefined()
    expect(await readCurrentFigurePointerFile(path)).toBeUndefined()
    expect(await readCurrentPointer(path, CASE_ID, FIGURE_ID)).toBeUndefined()

    const refA = `drawing_artifact@${'1'.repeat(64)}`
    await publishCurrentPointer(path, pointer(refA), undefined)
    expect(await readCurrentFigurePointer(dir, 1)).toMatchObject({ figureNumber: 1, artifactRef: refA })
    expect(await readCurrentFigurePointerFile(path)).toMatchObject({ figureNumber: 1 })
    await expect(readCurrentPointer(path, 'other-case' as CaseId, FIGURE_ID))
      .rejects.toMatchObject({ code: 'file_conflict' })
    writeFileSync(path, JSON.stringify({ ...pointer(refA), figureNumber: 2 }))
    await expect(readCurrentFigurePointer(dir, 1)).rejects.toMatchObject({ code: 'file_conflict' })

    const mismatchDir = makeTempDir()
    const suffixDir = join(mismatchDir, 'figure-sources', 'current')
    mkdirSync(suffixDir, { recursive: true })
    const mismatchPath = join(suffixDir, 'fig1.json')
    writeFileSync(mismatchPath, JSON.stringify({ ...pointer(refA), figureNumber: 2 }))
    await expect(readCurrentFigurePointerFile(mismatchPath)).resolves.toMatchObject({ figureNumber: 2 })
    writeFileSync(join(suffixDir, 'fig1x.json'), JSON.stringify({ ...pointer(refA), panelSuffix: 'other' }))
    await expect(readCurrentFigurePointer(mismatchDir, 1, 'x')).rejects.toMatchObject({ code: 'file_conflict' })

    const badDir = makeTempDir()
    writeFileSync(join(badDir, 'bad.json'), 'not json')
    await expect(readCurrentFigurePointerFile(join(badDir, 'bad.json')))
      .rejects.toThrow(/不是合法 JSON/)
    await expect(readCurrentFigurePointerFile(badDir)).rejects.toThrow(/当前版本指针不可读/)

    const valid = pointer(refA)
    const variants: unknown[] = [
      null,
      [],
      'text',
      { ...valid, version: 2 },
      { ...valid, caseId: 1 },
      { ...valid, figureId: 1 },
      { ...valid, figureNumber: '1' },
      { ...valid, artifactRef: 1 },
      { ...valid, artifactDigest: 1 },
      { ...valid, sources: null },
      { ...valid, sources: [] },
      { ...valid, sources: 'x' },
      { ...valid, deliveryEligible: 'yes' },
      { ...valid, sources: { ...valid.sources, input: { ref: 1, sha256: 'x' } } },
      { ...valid, sources: { ...valid.sources, geometry: [] } },
      { ...valid, sources: { ...valid.sources, svg: null } },
      { ...valid, sources: { ...valid.sources, svg: { ref: 'x', sha256: 1 } } },
    ]
    for (const [index, variant] of variants.entries()) {
      const file = join(badDir, `variant-${String(index)}.json`)
      writeFileSync(file, JSON.stringify(variant))
      await expect(readCurrentFigurePointerFile(file))
        .rejects.toMatchObject({ code: 'tool_execution_failed' })
    }
    const eligible = join(badDir, 'eligible.json')
    writeFileSync(eligible, JSON.stringify({ ...valid, deliveryEligible: true }))
    expect(await readCurrentFigurePointerFile(eligible)).toMatchObject({ deliveryEligible: true })
  })

  it('writes immutable sources idempotently, rejects conflicts and surfaces read errors', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'source.txt')
    const text = '{"source":true}'
    const sha = sha256Hex(text)
    await writeImmutableSource(path, text, sha, '输入来源')
    await writeImmutableSource(path, text, sha, '输入来源')
    const otherText = '{"source":false}'
    await expect(writeImmutableSource(path, otherText, sha256Hex(otherText), '输入来源'))
      .rejects.toMatchObject({ code: 'file_conflict' })

    const mismatched = join(dir, 'mismatch.txt')
    await expect(writeImmutableSource(mismatched, text, '0'.repeat(64), '输入来源'))
      .rejects.toMatchObject({ code: 'tool_execution_failed' })
    await expect(writeImmutableSource(dir, text, sha, '输入来源')).rejects.toThrow(/EISDIR|directory/)
  })

  it('maps lock contention timeout onto file_conflict', async () => {
    const dir = makeTempDir()
    const path = join(dir, 'figure-sources', 'current', 'fig1.json')
    mkdirSync(join(dir, 'figure-sources', 'current'), { recursive: true })
    writeFileSync(`${path}.lock`, `${process.pid}\n`, 'utf8')
    await expect(publishCurrentPointer(path, pointer(`drawing_artifact@${'3'.repeat(64)}`), undefined))
      .rejects.toMatchObject({ code: 'file_conflict' })
  }, 10_000)
})
