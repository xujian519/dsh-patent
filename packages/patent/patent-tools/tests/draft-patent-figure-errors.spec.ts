import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import { SvgAnnotateError } from '../src/figure/svg-annotate.ts'

/** 草稿工具：落版/复核异常与渲染器非草稿异常的映射。 */

const fault = vi.hoisted(() => ({
  submissionError: undefined as Error | undefined,
  checkError: undefined as Error | undefined,
}))

vi.mock('../src/figure/submission-page.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/figure/submission-page.ts')>()
  return {
    ...actual,
    buildSubmissionPage: (...args: Parameters<typeof actual.buildSubmissionPage>) => {
      if (fault.submissionError !== undefined) throw fault.submissionError
      return actual.buildSubmissionPage(...args)
    },
  }
})

vi.mock('../src/figure/render-check.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/figure/render-check.ts')>()
  return {
    ...actual,
    checkFigureRendering: (...args: Parameters<typeof actual.checkFigureRendering>) => {
      if (fault.checkError !== undefined) throw fault.checkError
      return actual.checkFigureRendering(...args)
    },
  }
})

const SECTION_INPUT = {
  sections: {
    parts: [{ outline: [[0, 0], [40, 0], [40, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } }],
    labels: [{ text: '1', at: [52, 10], from: [40, 10] }],
  },
}

const signal = new AbortController().signal

function argsOf(): {
  case_id: string
  figure_number: number
  type_id: string
  figure_input: Record<string, unknown>
} {
  return {
    case_id: 'case-1',
    figure_number: 1,
    type_id: 'mechanical.section',
    figure_input: SECTION_INPUT,
  }
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected rejection')
}

describe('draft_patent_figure error mapping', () => {
  it('maps layout and render-check failures into invalid_tool_input and rethrows other errors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-errors-'))
    try {
      const tool = (style?: unknown) => createDraftPatentFigureTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        ...(style === undefined ? {} : { resolveStyle: async () => style as never }),
      })
      const run = async (dep: ReturnType<typeof tool>) => failureOf(() => dep.execute(argsOf(), { signal } as never))

      fault.submissionError = new SvgAnnotateError('invalid_svg', 'mock svg')
      expect(await run(tool())).toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('附图落版失败：mock svg') as string })

      fault.submissionError = new RangeError('mock range')
      expect(await run(tool())).toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('附图落版失败：mock range') as string })

      fault.submissionError = new Error('layout boom')
      const layoutBoom = await run(tool())
      expect(layoutBoom).toBeInstanceOf(Error)
      expect((layoutBoom as Error).message).toBe('layout boom')
      fault.submissionError = undefined

      fault.checkError = new SvgAnnotateError('too_large', 'mock check')
      expect(await run(tool())).toMatchObject({ code: 'invalid_tool_input', message: expect.stringContaining('附图复核被拒：mock check') as string })

      fault.checkError = new Error('check boom')
      const checkBoom = await run(tool())
      expect(checkBoom).toBeInstanceOf(Error)
      expect((checkBoom as Error).message).toBe('check boom')
      fault.checkError = undefined

      const explodingStyle = {
        get style(): never {
          throw new Error('style boom')
        },
      }
      const styleBoom = await run(tool(explodingStyle))
      expect(styleBoom).toBeInstanceOf(Error)
      expect((styleBoom as Error).message).toBe('style boom')
    } finally {
      fault.submissionError = undefined
      fault.checkError = undefined
      rmSync(root, { recursive: true, force: true })
    }
  })
})
