import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { PatentToolError } from '../src/error.ts'
import { annotateRenderedSvg } from '../src/tool/figure-render-plan.ts'
import { stampDotDocumentTitle } from '../src/tool/figure-delivery.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, writeFile: vi.fn() }
})

const writeFileMock = vi.mocked(writeFile)

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
<g id="node-a" class="node">
<title>a</title>
<polygon points="10,10 60,10 60,40 10,40"/>
<text x="35" y="30">Input Sensor</text>
</g>
</svg>`

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-figure-io-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
afterEach(() => { writeFileMock.mockReset() })

describe('figure write-back failures', () => {
  it('wraps an annotation write failure as tool_execution_failed', async () => {
    const path = join(dir, 'annotate.svg')
    writeFileSync(path, SVG)
    writeFileMock.mockRejectedValueOnce(new Error('ENOSPC: no space left on device'))
    const warnings: string[] = []
    const error = await annotateRenderedSvg(path, [{ label: 'Input Sensor', numeral: '20' }], warnings)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PatentToolError)
    const failure = error as PatentToolError
    expect(failure.name).toBe('PatentToolError')
    expect(failure.code).toBe('tool_execution_failed')
    expect(failure.message).toContain('引线标注写回')
    expect(failure.message).toContain('ENOSPC')
    expect(warnings).toEqual([])
  })

  it('wraps a document-title write failure as tool_execution_failed', async () => {
    const path = join(dir, 'title.svg')
    writeFileSync(path, '<svg></svg>')
    writeFileMock.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    const error = await stampDotDocumentTitle(path, 'svg', 'T')
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PatentToolError)
    const failure = error as PatentToolError
    expect(failure.name).toBe('PatentToolError')
    expect(failure.code).toBe('tool_execution_failed')
    expect(failure.message).toContain('文档标题写回')
    expect(failure.message).toContain('EACCES')
  })
})
