import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GraphvizRenderOutcome, GraphvizRenderSpec } from '../src/figure/graphviz-renderer.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { createGeneratePatentFigureTool } from '../src/tool/generate-patent-figure.ts'

/** 单次调用显式不落版时，体例仍按部署默认法域解析（不落版不等于回落 cnipa）。 */

const signal = new AbortController().signal
const exec = { signal } as never

const flowSteps = [
  { id: 'start', label: '开始', shape: 'ellipse' as const, next: ['end'] },
  { id: 'end', label: '结束', shape: 'ellipse' as const, next: [] },
]

/** 写出可解析尺寸的 SVG，满足落版之外的渲染路径。 */
function okRenderer(): (spec: GraphvizRenderSpec) => Promise<GraphvizRenderOutcome> {
  return (spec) => {
    const out = join(spec.outputDir, `${spec.filename}.${spec.format}`)
    writeFileSync(out, '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><text>ok</text></svg>')
    return Promise.resolve({ ok: true, path: out })
  }
}

describe('generate_patent_figure 体例法域', () => {
  it('target_office:none 不落版，体例仍按部署默认法域解析', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-fig-office-'))
    let requested: { office: string; typeId: string } | undefined
    const tool = createGeneratePatentFigureTool({
      render: okRenderer(),
      outputDir: join(dir, 'figs'),
      cwd: dir,
      targetOffice: 'pct',
      resolveStyle: async (request) => {
        requested = request
        return resolveDrawingStyle(request)
      },
    })
    try {
      await expect(tool.execute({
        figure_type: 'flowchart',
        steps: flowSteps,
        target_office: 'none',
      }, exec)).resolves.toBeDefined()
      expect(requested).toMatchObject({ office: 'pct', typeId: 'software.flow' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
