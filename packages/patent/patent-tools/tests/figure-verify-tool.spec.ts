import { describe, expect, it, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordDigest, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ApprovalReceiptVerifier, ApprovalVerificationRequest, CaseId, ComponentId, FigureId, PdirSemantic, RelationId, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import {
  createScopedAcceptanceArtifactReader,
  getArtifact,
  putArtifact,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { createGeneratePatentFigureTool } from '../src/tool/generate-patent-figure.ts'
import { createVerifyPatentFigureTool, type VerifyPatentFigureDeps } from '../src/tool/verify-patent-figure.ts'
import { readManagedFigureSource } from '../src/figure/scope-source.ts'
import {
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  serializeDrawingArtifactV2,
  serializeLegacyArtifact,
} from '../src/figure/artifact.ts'
import { parseFigureAcceptanceJson } from '../src/figure/acceptance.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'
import { createMemoryFigurePort, seedManagedPdirArtifact } from './managed-scope-fixture.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

/** 工具执行结果里的可见文本。 */
function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/** 建一个只挂了本工具的运行时。 */
async function ctxWith(
  cwd: string,
  workRoot: string | null = cwd,
  approvals?: () => ApprovalReceiptVerifier | undefined,
  allowCasePath = true,
  overrides: Partial<VerifyPatentFigureDeps> = {},
): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createVerifyPatentFigureTool({
    cwd,
    ...(workRoot === null ? {} : { workRoot }),
    ...(allowCasePath ? { allowCasePath: true } : {}),
    ...(approvals === undefined ? {} : { approvals }),
    ...overrides,
  }))
  return ctx
}

/** 一张最小 SVG。 */
function svg(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40">
  <g fill="none" stroke="#000000" stroke-width="0.35">
${body}
  </g>
</svg>`
}

/** 一张 v2 制品：给定 SVG 作为交付链与支持证据，图型 dot.raw（净距判据 0.5 毫米）。 */
async function putV2Artifact(
  caseDir: string,
  svgText: string,
  content?: PdirSemantic['figures'][number]['content'],
): Promise<{ ref: string }> {
  const svgRef: SourceContentRef = {
    ref: (await putArtifact(caseDir, {
      name: 'drawing_artifact',
      text: svgText,
      stageId: 'generate_patent_figure',
      manifestId: 'patent_figure',
      runId: 'v2-svg',
    })).ref,
    sha256: sha256Hex(svgText),
    mediaType: 'image/svg+xml',
  }
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: caseDir as CaseId,
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as FigureId,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
      ...(content === undefined ? {} : { content }),
    }],
  }
  const artifact = buildDrawingArtifactV2({
    pdir,
    figureId: 'fig-1' as FigureId,
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    configDigest: 'e'.repeat(64),
    ruleVersion: '1',
    chain: { checkedSvgSha256: sha256Hex(svgText), deliveredSvgSha256: sha256Hex(svgText) },
    supportingEvidence: [svgRef],
  })
  return putArtifact(caseDir, {
    name: 'drawing_artifact',
    text: serializeDrawingArtifactV2(artifact).text,
    stageId: 'generate_patent_figure',
    manifestId: 'patent_figure',
    runId: 'v2-artifact',
  })
}

describe('verify_patent_figure', () => {
  it('量测值随文本返回：画布、文字数、线宽与取向分布', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg([
        '<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>',
        '<line x1="4" y1="20" x2="12" y2="20" stroke-width="0.25"/>',
        '<text x="60" y="20" font-size="3.5" text-anchor="middle" fill="#000000" stroke="none">1</text>',
      ].join('\n')))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf1'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect(result.isError).toBe(false)
      const body = text(result)
      expect(body).toContain('附图渲染复核：fig1.svg')
      expect(body).toContain('绝对路径：')
      expect(body).toContain('画布 120×40 毫米')
      expect(body).toContain('文字元素 1 个')
      expect(body).toContain('0.25mm×1')
      expect(body).toContain('0.5mm×1')
      expect(body).toContain('未发现问题')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('文字被线条贯穿时在 findings 里报出，并给出量测口径', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg([
        '<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>',
        '<line x1="30" y1="20" x2="80" y2="10" stroke-width="0.25"/>',
        '<text x="80" y="11.2" font-size="3.5" text-anchor="middle" fill="#000000" stroke="none">3</text>',
      ].join('\n')))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf2'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string; message: string }[] } }
      expect(value.value.findings.map(finding => finding.check)).toEqual(['text-crossed-by-line'])
      expect(text(result)).toContain('[text-crossed-by-line]')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('textCount=0 且无元数据时补充 advisory not-measured 发现', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg('<path d="M10 10 L30 30" stroke-width="0.25"/>'))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-nm'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string; advisory?: boolean; message: string }[] } }
      const unmeasured = value.value.findings.find(finding => finding.check === 'not-measured')
      expect(unmeasured?.advisory).toBe(true)
      expect(unmeasured?.message).toContain('Q3a shadow')
      expect(text(result)).toContain('（提示级：报告但不阻断交付）')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('textCount=0 但旁有生成侧字号元数据时不报未量测', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg('<path d="M10 10 L30 30" stroke-width="0.25"/>'))
      writeFileSync(join(dir, 'fig1.figure-input.json'), JSON.stringify({ sections: { label_font_size_mm: 4 } }))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-meta'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string; advisory?: boolean }[] } }
      expect(value.value.findings.filter(finding => finding.check === 'not-measured')).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('两条引线交叉时在 findings 里报出', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg([
        '<line x1="20" y1="10" x2="40" y2="30" stroke-width="0.25" data-dsh-role="leader"/>',
        '<line x1="20" y1="30" x2="40" y2="10" stroke-width="0.25" data-dsh-role="leader"/>',
      ].join('\n')))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-leader'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string; advisory?: boolean }[] } }
      expect(value.value.findings.filter(finding => finding.advisory !== true).map(finding => finding.check)).toEqual(['leader-crossing'])
      expect(text(result)).toContain('[leader-crossing]')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('delivery_review=true 时加查横向、框线与图面词语', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg([
        '<rect x="1" y="1" width="118" height="38" fill="none" stroke="#000"/>',
        '<text x="60" y="20" font-size="3.5" text-anchor="middle" fill="#000000" stroke="none">controller</text>',
      ].join('\n')))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-delivery'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', delivery_review: true } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string }[] } }
      expect(value.value.findings.map(finding => finding.check)).toEqual(
        expect.arrayContaining(['figure-orientation', 'figure-frame', 'figure-wording']),
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('交付复核按专利类型与目标法域分级：实用新型照片阻断、pct 横向降为提示', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg('<image href="photo.png" width="10" height="10"/>'))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-adv'), name: 'verify_patent_figure', arguments: {
        svg_path: 'fig1.svg',
        delivery_review: true,
        patent_type: 'utility_model',
        target_office: 'pct',
        figure_content: { content: 'structure', source: 'photo', purpose: '整体结构图' },
      } })
      expect(result.isError).toBe(false)
      const value = result as { value: { findings: { check: string; message: string; advisory?: boolean; not_assessed?: boolean }[] } }
      expect(value.value.findings.find(finding => finding.check === 'figure-photo')?.advisory).toBeUndefined()
      expect(value.value.findings.find(finding => finding.check === 'figure-photo')?.message).toContain('形状、构造')
      expect(value.value.findings.find(finding => finding.check === 'figure-orientation')?.advisory).toBe(true)
      expect(text(result)).toContain('（提示级：报告但不阻断交付）')

      const container = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-container'), name: 'verify_patent_figure', arguments: {
        svg_path: 'fig1.svg',
        delivery_review: true,
        patent_type: 'utility_model',
      } })
      expect(container.isError).toBe(false)
      const containerValue = container as { value: { findings: { check: string; not_assessed?: boolean }[] } }
      expect(containerValue.value.findings.find(finding => finding.check === 'figure-photo')).toBeUndefined()
      expect(containerValue.value.findings.find(finding => finding.check === 'figure-raster-container')?.not_assessed).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('检查源旁生成侧字号元数据的多种形态', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), svg('<path d="M10 10 L30 30" stroke-width="0.25"/>'))
      const valid = [
        JSON.stringify({ sections: { label_font_size_mm: 4 } }),
        JSON.stringify({ label_font_size_mm: 4 }),
        JSON.stringify({ generation_metrics: { font_size_mm: 4 } }),
      ]
      for (const content of valid) {
        writeFileSync(join(dir, 'fig1.figure-input.json'), content)
        const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-meta-ok'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
        const findings = (result as { value: { findings: { check: string; advisory?: boolean }[] } }).value.findings
        expect(findings.some(finding => finding.check === 'not-measured' && finding.advisory === true)).toBe(false)
      }
      const invalid = [
        '{',
        '[]',
        'null',
        '"x"',
        '{}',
        JSON.stringify({ sections: [] }),
        JSON.stringify({ sections: { label_font_size_mm: 0 } }),
        JSON.stringify({ generation_metrics: [] }),
        JSON.stringify({ label_font_size_mm: 'x' }),
      ]
      for (const content of invalid) {
        writeFileSync(join(dir, 'fig1.figure-input.json'), content)
        const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-meta-bad'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
        const findings = (result as { value: { findings: { check: string; advisory?: boolean }[] } }).value.findings
        expect(findings.some(finding => finding.check === 'not-measured' && finding.advisory === true)).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('文件缺失报 file_not_found，不安全 SVG 报 invalid_tool_input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      const missing = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf3'), name: 'verify_patent_figure', arguments: { svg_path: 'nope.svg' } })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('SVG 文件不存在：nope.svg')

      // 目录当路径：读得出「存在」但读不出文本，报 invalid_tool_input 而不是 file_not_found。
      mkdirSync(join(dir, 'adir'))
      const asDirectory = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf3b'), name: 'verify_patent_figure', arguments: { svg_path: 'adir' } })
      expect(asDirectory.isError).toBe(true)
      expect(text(asDirectory)).toContain('SVG 文件不可读：adir')

      writeFileSync(join(dir, 'unsafe.svg'), '<!ENTITY x "y"><svg></svg>')
      const unsafe = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf4'), name: 'verify_patent_figure', arguments: { svg_path: 'unsafe.svg' } })
      expect(unsafe.isError).toBe(true)
      expect(text(unsafe)).toContain('SVG 复核被拒')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('verify_patent_figure 量测缺省', () => {
  it('未注入 cwd 时以 process.cwd 为基准解析绝对路径', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      const file = join(dir, 'abs.svg')
      writeFileSync(file, svg('<text x="10" y="10" font-size="3.5" text-anchor="middle" fill="#000000" stroke="none">1</text>'))
      const ctx = trackContext(new Context())
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.tools.register(createVerifyPatentFigureTool())
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-abs'), name: 'verify_patent_figure', arguments: { svg_path: file } })
      expect(result.isError).toBe(false)
      expect(text(result)).toContain('文字元素 1 个')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('注入标号净距时报告每条引线的源图净距', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      writeFileSync(join(dir, 'gap.svg'), svg([
        '<line x1="40" y1="20" x2="50" y2="20" stroke="#000000" data-dsh-role="leader" data-annotation-id="g1"/>',
        '<text x="51" y="20.75" font-size="3.5" fill="#000000" stroke="none" data-annotation-id="g1">1</text>',
      ].join('\n')))
      const ctx = trackContext(new Context())
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.tools.register(createVerifyPatentFigureTool({ cwd: dir, labelGapMm: 1, labelGapToleranceMm: 0.2 }))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-gap'), name: 'verify_patent_figure', arguments: { svg_path: 'gap.svg' } })
      expect(result.isError).toBe(false)
      const value = (result as { value: { labelGaps?: unknown[]; findings: unknown[] } }).value
      expect(value.labelGaps).toEqual([{ text: '1', gapMm: 1 }])
      expect(value.findings.filter(finding => (finding as { check?: string }).check === 'label-gap')).toEqual([])
      expect(text(result)).toContain('标号净距（1 条，最多列 12 条）：1→1.00mm')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('画布尺寸缺失与无量测图元时给出缺省文本', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'bare.svg'), '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>')
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf5'), name: 'verify_patent_figure', arguments: { svg_path: 'bare.svg' } })
      expect(result.isError).toBe(false)
      const value = result as { value: { widthMm?: number; strokeWidthMm: unknown[]; orientationDeg: unknown[] } }
      expect(value.value.widthMm).toBeUndefined()
      expect(value.value.strokeWidthMm).toEqual([])
      expect(value.value.orientationDeg).toEqual([])
      const body = text(result)
      expect(body).toContain('根元素未声明画布尺寸')
      expect(body).toContain('线宽分布：无')
      expect(body).toContain('线段取向（按线段数）：无')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('generate_patent_figure → verify_patent_figure 联合复核', () => {
  it('工具生成的剖视图通过独立复核：无缺陷（两个模块各自解析同一张图）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const outDir = join(dir, 'figs')
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.tools.register(createGeneratePatentFigureTool({
      render: () => Promise.resolve({ ok: false, code: 'render_failed', error: '矢量图型不应走 Graphviz 渲染' }),
      outputDir: outDir,
      cwd: dir,
    }))
    ctx.tools.register(createVerifyPatentFigureTool({ cwd: dir }))
    try {
      const generated = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('gv1'),
        name: 'generate_patent_figure',
        arguments: {
          figure_type: 'cross_section',
          sections: {
            parts: [
              // 零件名（数字）画在轮廓右上角之外；中心线沿中高向两侧外延，不穿过数字占位框。
              { label: '1', outline: [[0, 0], [60, 0], [60, 24], [0, 24]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } },
              { outline: [[60, 0], [72, 0], [72, 24], [60, 24]], hatch: 'none' },
            ],
            // 第二个零件的标号在零件上方、由竖直引线引出。
            labels: [{ text: '2', at: [84, 34], from: [72, 12] }],
            centerlines: [{ from: [-14, 12], to: [56, 12] }],
          },
        },
      })
      expect(generated.isError).toBe(false)
      const verified = await executeToolFixture(ctx, { signal, callId: ToolCallId('gv2'), name: 'verify_patent_figure', arguments: { svg_path: 'figs/fig1.svg' } })
      expect(verified.isError).toBe(false)
      const value = verified as { value: { findings: unknown[]; textCount: number } }
      expect(value.value.findings).toEqual([])
      expect(value.value.textCount).toBe(2)
      expect(text(verified)).toContain('未发现问题')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('verify_patent_figure 标号净距', () => {
  /** 字号 4 的「3」：占位框 x∈[78.8,81.2]、y∈[17,20.48]；`y` 处的横线距框上边界 `y`−17 毫米。 */
  const figure = (y: number): string => svg([
    `<line x1="70" y1="${y}" x2="90" y2="${y}" stroke-width="0.25"/>`,
    '<text x="80" y="20" font-size="4" text-anchor="middle" fill="#000000" stroke="none">3</text>',
  ].join('\n'))

  /** 复核给定 SVG 文本的 findings。 */
  async function verify(dir: string, body: string, args: Record<string, unknown>): Promise<{ check: string; message: string }[]> {
    writeFileSync(join(dir, 'fig1.svg'), body)
    const result = await ctxWith(dir).then(ctx => executeToolFixture(ctx, {
      signal, callId: ToolCallId('vc1'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', ...args },
    }))
    expect(result.isError).toBe(false)
    return (result as { value: { findings: { check: string; message: string }[] } }).value.findings
  }

  it('缺省净距 1.5 毫米：贴线 1 毫米报出并给出量测距离', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      const findings = await verify(dir, figure(16), {})
      expect(findings.map(finding => finding.check)).toEqual(['text-clearance'])
      expect(findings[0]?.message).toContain('仅 1 毫米')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('text_clearance_mm 可收紧与放宽：0.5 不报、3 报出 2 毫米外的线', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      expect(await verify(dir, figure(16), { text_clearance_mm: 0.5 })).toEqual([])
      const widened = await verify(dir, figure(15), { text_clearance_mm: 3 })
      expect(widened.map(finding => finding.check)).toEqual(['text-clearance'])
      expect(widened[0]?.message).toContain('不足 3 毫米净距')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('text_clearance_mm: 0 关闭该判据，其他判据不受影响', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      expect(await verify(dir, figure(16), { text_clearance_mm: 0 })).toEqual([])
      const pierced = await verify(dir, svg([
        '<line x1="80" y1="10" x2="80" y2="30" stroke-width="0.25"/>',
        '<text x="80" y="20" font-size="4" text-anchor="middle" fill="#000000" stroke="none">3</text>',
      ].join('\n')), { text_clearance_mm: 0 })
      expect(pierced.map(finding => finding.check)).toEqual(['text-crossed-by-line'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('负净距被拒，并指明参数名', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), figure(16))
      const result = await executeToolFixture(ctx, {
        signal, callId: ToolCallId('vc2'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', text_clearance_mm: -1 },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('text_clearance_mm 必须是非负数')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('工具自己画的剖视图用同一缺省净距复核：不报', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const outDir = join(dir, 'figs')
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.tools.register(createGeneratePatentFigureTool({
      render: () => Promise.resolve({ ok: false, code: 'render_failed', error: '矢量图型不应走 Graphviz 渲染' }),
      outputDir: outDir,
      cwd: dir,
    }))
    ctx.tools.register(createVerifyPatentFigureTool({ cwd: dir }))
    try {
      const generated = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vc3'),
        name: 'generate_patent_figure',
        arguments: {
          figure_type: 'cross_section',
          sections: {
            parts: [{ outline: [[0, 0], [40, 0], [40, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3 } }],
            labels: [{ text: '1', at: [52, 10], from: [40, 10] }],
          },
        },
      })
      expect(generated.isError).toBe(false)
      const verified = await executeToolFixture(ctx, { signal, callId: ToolCallId('vc4'), name: 'verify_patent_figure', arguments: { svg_path: 'figs/fig1.svg' } })
      const body = text(verified)
      // 水平引线只触发提示级 leader-angle；引线止于数字外框，因此没有 text-clearance。
      expect(body).toContain('[leader-angle]')
      expect(body).toContain('提示级：报告但不阻断交付')
      expect(body).not.toContain('text-clearance')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('verify_patent_figure 图内层级 ↔ 权项', () => {
  const FIGURE = svg([
    '<rect x="10" y="10" width="30" height="12" stroke-width="0.5"/>',
    '<rect x="44" y="14" width="8" height="4" stroke-width="0.5"/>',
  ].join('\n'))

  it('同时给出 hierarchy 与 claims 时核对其一致性', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      writeFileSync(join(dir, 'fig1.svg'), FIGURE)
      const result = await ctxWith(dir).then(ctx => executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vh1'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          hierarchy: [{ parent: '3', child: '31' }, { parent: '3', child: '311' }],
          claims: '所述恒电位控制单元31的输入端311，其特征在于……',
        },
      }))
      expect(result.isError).toBe(false)
      const findings = (result as { value: { findings: { check: string; message: string; advisory?: boolean }[] } }).value.findings
      expect(findings.filter(finding => finding.advisory !== true).map(finding => finding.check)).toEqual(['figure-hierarchy'])
      expect(findings.find(finding => finding.check === 'figure-hierarchy')?.message).toContain('把 311 画在 3 之下')
      expect(text(result)).toContain('[figure-hierarchy]')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('只给 hierarchy 或只给 claims 时不判层级（无从核对）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      writeFileSync(join(dir, 'fig1.svg'), FIGURE)
      const ctx = await ctxWith(dir)
      const onlyHierarchy = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vh2'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', hierarchy: [{ parent: '3', child: '311' }] },
      })
      expect(onlyHierarchy.isError).toBe(false)
      const hierarchyFindings = (onlyHierarchy as { value: { findings: { advisory?: boolean }[] } }).value.findings
      expect(hierarchyFindings.filter(finding => finding.advisory !== true)).toEqual([])
      const onlyClaims = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vh3'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', claims: '所述恒电位控制单元31的输入端311，其特征在于……' },
      })
      expect(onlyClaims.isError).toBe(false)
      const claimsFindings = (onlyClaims as { value: { findings: { advisory?: boolean }[] } }).value.findings
      expect(claimsFindings.filter(finding => finding.advisory !== true)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('verify_patent_figure 字高下限', () => {
  const SMALL = svg([
    '<rect x="10" y="10" width="30" height="12" stroke-width="0.5"/>',
    '<text x="25" y="20" font-size="2" text-anchor="middle" fill="#000000" stroke="none">3</text>',
  ].join('\n'))

  it('min_font_mm 给出时低于下限的文字报出，量测值随结果返回', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    try {
      writeFileSync(join(dir, 'fig1.svg'), SMALL)
      const result = await ctxWith(dir).then(ctx => executeToolFixture(ctx, {
        signal, callId: ToolCallId('vf-min'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', min_font_mm: 3 },
      }))
      expect(result.isError).toBe(false)
      const value = result as { value: { minFontMm: number; findings: { check: string }[] } }
      expect(value.value.minFontMm).toBeGreaterThan(1)
      expect(value.value.findings.map(finding => finding.check)).toEqual(['font-below-minimum'])
      expect(text(result)).toContain('最小字高')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('部署内控下限（deps.minFontMm）在模型未传参时生效，模型传参覆盖它', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    ctx.tools.register(createVerifyPatentFigureTool({ cwd: dir, minFontMm: 3 }))
    try {
      writeFileSync(join(dir, 'fig1.svg'), SMALL)
      const byDefault = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-dflt'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg' } })
      expect((byDefault as { value: { findings: { check: string }[] } }).value.findings.map(finding => finding.check)).toEqual(['font-below-minimum'])
      const overridden = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-over'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', min_font_mm: 1 } })
      expect((overridden as { value: { findings: unknown[] } }).value.findings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('min_font_mm 非正数被拒，并指明参数名', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-verify-'))
    const ctx = await ctxWith(dir)
    try {
      writeFileSync(join(dir, 'fig1.svg'), SMALL)
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('vf-bad'), name: 'verify_patent_figure', arguments: { svg_path: 'fig1.svg', min_font_mm: 0 } })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('min_font_mm 必须是正数')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})



/** 建一份带 PDIR-G 的 v2 artifact，返回制品引用。 */
async function seedV2Artifact(
  caseDir: string,
  caseRoot: string,
  svgText: string,
  geometryText: string,
): Promise<string> {
  writeFileSync(join(caseRoot, 'fig1.svg'), svgText)
  const svgRef: SourceContentRef = {
    ref: (await putArtifact(caseDir, {
      name: 'drawing_artifact',
      text: svgText,
      stageId: 'generate_patent_figure',
      manifestId: 'patent_figure',
      runId: 'v2-svg',
    })).ref,
    sha256: sha256Hex(svgText),
    mediaType: 'image/svg+xml',
  }
  const geometryRef: SourceContentRef = {
    ref: (await putArtifact(caseDir, {
      name: 'drawing_artifact',
      text: geometryText,
      stageId: 'generate_patent_figure',
      manifestId: 'patent_figure',
      runId: 'v2-geometry',
    })).ref,
    sha256: sha256Hex(geometryText),
    mediaType: 'application/json',
  }
  const pdirValue: PdirSemantic = {
    document: {
      version: 1,
      caseId: caseDir as CaseId,
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as FigureId,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  const artifact = buildDrawingArtifactV2({
    pdir: pdirValue,
    figureId: 'fig-1' as FigureId,
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    configDigest: 'e'.repeat(64),
    ruleVersion: '1',
    chain: { checkedSvgSha256: sha256Hex(svgText), deliveredSvgSha256: sha256Hex(svgText) },
    geometryContent: geometryRef,
    supportingEvidence: [svgRef],
  })
  return (await putArtifact(caseDir, {
    name: 'drawing_artifact',
    text: serializeDrawingArtifactV2(artifact).text,
    stageId: 'generate_patent_figure',
    manifestId: 'patent_figure',
    runId: 'v2-artifact',
  })).ref
}

describe('verify_patent_figure acceptance_out', () => {
  /** 把一张 SVG 与一份 legacy artifact 放进案件制品库。 */
  async function seed(caseDir: string, root: string, svgText: string) {
    writeFileSync(join(root, 'fig1.svg'), svgText)
    const digest = sha256Hex(svgText)
    const artifact = buildLegacyDrawingArtifact({
      caseId: caseDir as CaseId,
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'artifact://figure-input/1', sha256: digest, mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: digest,
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: digest,
      deliveredSvgSha256: digest,
    })
    const meta = await putArtifact(caseDir, {
      name: 'drawing_artifact',
      text: serializeLegacyArtifact(artifact).text,
      stageId: 'generate_patent_figure',
      manifestId: 'patent_figure',
      runId: 'figure-run',
    })
    expect(meta.ref).toBe(serializeLegacyArtifact(artifact).ref)
    return { artifact, meta }
  }

  /** 建两张 legacy 图 artifact 并合并出含两图记录的案件级验收文件。 */
  async function seedTwoFigureParent(
    ctx: Context,
    caseDir: string,
    root: string,
    svgText: string,
  ): Promise<{ meta1: { ref: string }; meta2: { ref: string }; mergedRef: string }> {
    const { meta: meta1 } = await seed(caseDir, root, svgText)
    writeFileSync(join(root, 'fig2.svg'), svgText)
    const digest = sha256Hex(svgText)
    const artifact2 = buildLegacyDrawingArtifact({
      caseId: caseDir as CaseId,
      figureId: 'fig-2' as FigureId,
      figureNumber: 2,
      inputContent: { ref: 'artifact://figure-input/2', sha256: digest, mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: digest,
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: digest,
      deliveredSvgSha256: digest,
    })
    const meta2 = await putArtifact(caseDir, {
      name: 'drawing_artifact',
      text: serializeLegacyArtifact(artifact2).text,
      stageId: 'generate_patent_figure',
      manifestId: 'patent_figure',
      runId: 'figure-run-2',
    })
    const first = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('vf-two-first'),
      name: 'verify_patent_figure',
      arguments: { svg_path: 'fig1.svg', artifact_ref: meta1.ref, case_id: caseDir },
    })
    const firstRef = (first as { value: { acceptance: { ref: string } } }).value.acceptance.ref
    const second = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('vf-two-second'),
      name: 'verify_patent_figure',
      arguments: { svg_path: 'fig2.svg', artifact_ref: meta2.ref, parent_acceptance_ref: firstRef, case_id: caseDir },
    })
    const mergedRef = (second as { value: { acceptance: { ref: string } } }).value.acceptance.ref
    return { meta1, meta2, mergedRef }
  }

  it('rejects merging a parent acceptance file from another case', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-parent-case-'))
    const caseDir = join(root, 'case')
    const otherDir = join(root, 'other')
    mkdirSync(caseDir)
    mkdirSync(otherDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const { meta: otherMeta } = await seed(otherDir, root, svgText)
      const otherResult = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-other-case-accept'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', artifact_ref: otherMeta.ref, case_id: otherDir },
      })
      expect(otherResult.isError).toBe(false)
      const otherRef = (otherResult as { value: { acceptance: { ref: string } } }).value.acceptance.ref
      const stored = await getArtifact(otherDir, otherRef)
      const copied = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: stored.text,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'copy-parent',
      })
      expect(copied.ref).toBe(otherRef)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-parent-other-case'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: caseDir,
          parent_acceptance_ref: copied.ref,
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('验收记录无法合并到上一版')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a parent acceptance whose case figure index references a missing record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-parent-index-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<text x="10" y="20" font-size="3.5">1</text>')
      const { meta } = await seed(caseDir, root, svgText)
      const first = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-index-first'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', artifact_ref: meta.ref, case_id: caseDir },
      })
      const firstRef = (first as { value: { acceptance: { ref: string } } }).value.acceptance.ref
      const parent = parseFigureAcceptanceJson((await getArtifact(caseDir, firstRef)).text)
      const tamperedBase = {
        ...parent,
        case: {
          ...parent.case,
          figures: [
            ...parent.case.figures,
            { figureNumber: 2, artifactDigest: 'b'.repeat(64), recordDigest: 'c'.repeat(64) },
          ],
        },
      }
      const tampered = { ...tamperedBase, recordDigest: recordDigest(tamperedBase) }
      const badParent = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: JSON.stringify(tampered),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'bad-parent-index',
      })
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-parent-missing-record'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: caseDir,
          parent_acceptance_ref: badParent.ref,
          claims: '1. 一种装置，其特征在于，包括壳体（1）。',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('case.figures 与 figures 数量不一致')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads every figure artifact for case checks and sorts figure entries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-multi-artifacts-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<text x="10" y="20" font-size="3.5">1</text>')
      const { meta1, mergedRef } = await seedTwoFigureParent(ctx, caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-multi-case-checks'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta1.ref,
          case_id: caseDir,
          parent_acceptance_ref: mergedRef,
          claims: '1. 一种装置，其特征在于，包括壳体（1）。',
        },
      })
      expect(result.isError).toBe(false)
      const ref = (result as { value: { acceptance: { ref: string } } }).value.acceptance.ref
      const file = parseFigureAcceptanceJson((await getArtifact(caseDir, ref)).text)
      expect(file.case.figures.map(entry => entry.figureNumber)).toEqual([1, 2])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps missing and corrupt other-figure artifacts to tool errors', async () => {
    for (const mode of ['missing', 'corrupt'] as const) {
      const root = mkdtempSync(join(tmpdir(), `dsh-verify-artifact-${mode}-`))
      const caseDir = join(root, 'case')
      mkdirSync(caseDir)
      const ctx = await ctxWith(root, null)
      try {
        const svgText = svg('<text x="10" y="20" font-size="3.5">1</text>')
        const { meta1, meta2, mergedRef } = await seedTwoFigureParent(ctx, caseDir, root, svgText)
        const path = join(caseDir, 'artifacts', `${meta2.ref}.json`)
        if (mode === 'missing') rmSync(path)
        else {
          rmSync(path)
          writeFileSync(path, 'tampered')
        }
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`vf-artifact-${mode}`),
          name: 'verify_patent_figure',
          arguments: {
            svg_path: 'fig1.svg',
            artifact_ref: meta1.ref,
            case_id: caseDir,
            parent_acceptance_ref: mergedRef,
            claims: '1. 一种装置，其特征在于，包括壳体（1）。',
          },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('案级检查读取图 2 的 artifact')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })

  it('maps missing and corrupt parent acceptance reads to tool errors', async () => {
    for (const mode of ['missing', 'corrupt'] as const) {
      const root = mkdtempSync(join(tmpdir(), `dsh-verify-parent-read-${mode}-`))
      const caseDir = join(root, 'case')
      mkdirSync(caseDir)
      const ctx = await ctxWith(root, null)
      try {
        const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
        const { meta } = await seed(caseDir, root, svgText)
        let parentRef: string
        if (mode === 'missing') {
          parentRef = `figure_acceptance@${'a'.repeat(64)}`
        } else {
          const parent = await putArtifact(caseDir, {
            name: 'figure_acceptance',
            text: '{}',
            stageId: 'generate_patent_figure',
            manifestId: 'patent_figure',
            runId: 'corrupt-parent',
          })
          const path = join(caseDir, 'artifacts', `${parent.ref}.json`)
          rmSync(path)
          writeFileSync(path, 'tampered')
          parentRef = parent.ref
        }
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`vf-parent-read-${mode}`),
          name: 'verify_patent_figure',
          arguments: {
            svg_path: 'fig1.svg',
            artifact_ref: meta.ref,
            case_id: caseDir,
            parent_acceptance_ref: parentRef,
          },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('验收写盘读取上一版验收文件')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })

  it('rejects an unparsable parent acceptance file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-parent-bad-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const badParent = await putArtifact(caseDir, {
        name: 'figure_acceptance',
        text: '{',
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'bad-parent-json',
      })
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-parent-bad-json'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: caseDir,
          parent_acceptance_ref: badParent.ref,
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('不可用于合并')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('写出与 artifact 绑定的验收文件，其余检查为 not_assessed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(false)
      expect(text(result)).toContain('验收文件')
      expect(text(result)).toContain('草稿证据链')
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      expect(file.version).toBe(2)
      if (file.version !== 2) throw new Error('expected version 2 acceptance file')
      const record = file.figures[0]!
      expect(record.version).toBe(2)
      expect(record.evidenceGrade).toBe('basic')
      expect(record.artifactRef).toBe(meta.ref)
      expect(record.checks.renderCheck.status).toBe('passed')
      expect(record.checks.annotationCheck.status).toBe('not_assessed')
      expect(record.checks.deliveryReview?.status).toBe('not_assessed')
      expect(record.checks.compliance?.status).toBe('not_assessed')
      expect(record.reviewCriteria).toEqual({ render: {} })
      expect(record.manualReview.status).toBe('pending')
      const acceptance = (result as { value: { acceptance: { ref: string; path?: string; artifactRef: string } } }).value.acceptance
      expect(acceptance.artifactRef).toBe(meta.ref)
      expect(acceptance.path).toBe(join(root, 'figure-acceptance.json'))
      expect(acceptance.ref).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)
      const stored = await getArtifact(caseDir, acceptance.ref)
      expect(parseFigureAcceptanceJson(stored.text).recordDigest).toBe(file.recordDigest)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('merges parent_acceptance_ref into a case-level file with multiple figures', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-merge-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta: firstMeta } = await seed(caseDir, root, svgText)
      const firstResult = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-merge-first'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', artifact_ref: firstMeta.ref, case_id: caseDir },
      })
      const firstRef = (firstResult as { value: { acceptance: { ref: string } } }).value.acceptance.ref

      writeFileSync(join(root, 'fig2.svg'), svgText)
      const deps = {
        caseId: caseDir as CaseId,
        typeRef: { id: 'mechanical.section' as const, version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
        styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
        engine: { renderer: 'svg-emitter' as const, version: '1', environment: { fontFiles: [], platform: 'darwin' } },
        configDigest: 'e'.repeat(64),
        ruleVersion: '1',
      }
      const secondArtifact = buildLegacyDrawingArtifact({
        ...deps,
        figureId: 'fig-2' as FigureId,
        figureNumber: 2,
        inputContent: { ref: 'artifact://figure-input/2', sha256: sha256Hex(svgText), mediaType: 'application/json' },
        figureSourceDigest: sha256Hex(svgText),
        checkedSvgSha256: sha256Hex(svgText),
        deliveredSvgSha256: sha256Hex(svgText),
      })
      const secondMeta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: serializeLegacyArtifact(secondArtifact).text,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'figure-run-2',
      })
      const secondResult = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-merge-second'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig2.svg',
          acceptance_out: 'merged.json',
          parent_acceptance_ref: firstRef,
          artifact_ref: secondMeta.ref,
          case_id: caseDir,
        },
      })
      expect(secondResult.isError).toBe(false)
      const mergedRef = (secondResult as { value: { acceptance: { ref: string } } }).value.acceptance.ref
      expect(mergedRef).not.toBe(firstRef)
      const merged = parseFigureAcceptanceJson((await getArtifact(caseDir, mergedRef)).text)
      const first = parseFigureAcceptanceJson((await getArtifact(caseDir, firstRef)).text)
      expect(merged.figures.map(record => record.artifactRef)).toEqual([firstMeta.ref, secondMeta.ref])
      expect(merged.case.figures.map(entry => entry.figureNumber)).toEqual([1, 2])
      expect(merged.parentRecordDigest).toBe(first.recordDigest)
      expect(merged.figures[0]!.parentRecordDigest).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('writes computed case checks and claim bindings when claims are supplied', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-case-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<text x="10" y="20" font-size="3.5">1</text>')
      const svgRef: SourceContentRef = {
        ref: (await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text: svgText,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: 'v2-svg-case',
        })).ref,
        sha256: sha256Hex(svgText),
        mediaType: 'image/svg+xml',
      }
      const pdir: PdirSemantic = {
        document: {
          version: 1,
          caseId: caseDir as CaseId,
          applicationType: 'invention',
          components: [
            { id: 'c1' as ComponentId, name: '壳体', numeral: '1', kind: 'structure', evidence: [] },
            { id: 'c2' as ComponentId, name: '盖板', numeral: '2', kind: 'structure', evidence: [] },
          ],
          relations: [
            { id: 'r1' as RelationId, source: 'c1' as ComponentId, target: 'c2' as ComponentId, kind: 'connects', direction: 'undirected', evidence: [] },
          ],
          sources: [],
        },
        figures: [{
          id: 'fig-1' as FigureId,
          number: 1,
          typeId: 'software.flow',
          views: [],
          components: ['c1' as ComponentId, 'c2' as ComponentId],
          relations: ['r1' as RelationId],
          payload: {
            version: 1,
            flowchart: {
              steps: [
                { componentId: 'c1' as ComponentId, shape: 'box' },
                { componentId: 'c2' as ComponentId, shape: 'box' },
              ],
            },
          },
          annotations: [],
          constraints: [],
          issues: [],
        }],
      }
      const artifact = buildDrawingArtifactV2({
        pdir,
        figureId: 'fig-1' as FigureId,
        styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
        engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
        configDigest: 'e'.repeat(64),
        ruleVersion: '1',
        chain: { checkedSvgSha256: sha256Hex(svgText), deliveredSvgSha256: sha256Hex(svgText) },
        supportingEvidence: [svgRef],
      })
      const meta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: serializeDrawingArtifactV2(artifact).text,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'v2-case-artifact',
      })
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-case-checks'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          claims: '1. 一种装置，其特征在于，壳体（1）与盖板（2）连接。',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(false)
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      expect(file.case.checks.setConsistency.status).toBe('passed')
      expect(file.case.checks.claimReferenceCheck.status).toBe('passed')
      expect(file.case.checks.claimRelationCheck.status).toBe('passed')
      expect(file.case.claimBindings?.some(binding => binding.relation?.kind === 'connects')).toBe(true)
      const firstRef = (result as { value: { acceptance: { ref: string } } }).value.acceptance.ref
      const inherited = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-case-checks-inherited'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance-inherited.json',
          parent_acceptance_ref: firstRef,
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(inherited.isError).toBe(false)
      const inheritedFile = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance-inherited.json'), 'utf8'))
      expect(inheritedFile.case.checks.claimRelationCheck.status).toBe('passed')
      expect(inheritedFile.case.claimBindings).toEqual(file.case.claimBindings)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('把写盘复核判据写入验收记录', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-criteria-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-criteria'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          delivery_review: true,
          target_office: 'pct',
          patent_type: 'invention',
          text_clearance_mm: 0,
          min_font_mm: 1,
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(false)
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      expect(file.version).toBe(2)
      if (file.version !== 2) throw new Error('expected v2 acceptance file')
      expect(file.figures[0]?.reviewCriteria).toEqual({
        render: { textClearanceMm: 0, minFontMm: 1 },
        delivery: { office: 'pct', patentType: 'invention' },
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('把交付复核的阻断结论写进验收记录', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-delivery-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<image href="photo.png" width="10" height="10"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-delivery'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          delivery_review: true,
          patent_type: 'utility_model',
          figure_content: { content: 'structure', source: 'photo', purpose: '整体结构图' },
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(false)
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      const record = file.figures[0]!
      expect(record.checks.deliveryReview?.status).toBe('failed')
      expect(record.checks.deliveryReview?.findings[0]).toMatchObject({
        check: 'figure-photo',
        severity: 'blocking',
      })
      expect(record.checks.compliance?.status).toBe('not_assessed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('把交付复核的提示项与空结论写进验收记录', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-advisory-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const run = async (svgText: string, out: string, callId: string, extra: Record<string, unknown> = {}) => {
        const { meta } = await seed(caseDir, root, svgText)
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(callId),
          name: 'verify_patent_figure',
          arguments: {
            svg_path: 'fig1.svg',
            delivery_review: true,
            acceptance_out: out,
            artifact_ref: meta.ref,
            case_id: caseDir,
            ...extra,
          },
        })
        expect(result.isError).toBe(false)
        return parseFigureAcceptanceJson(readFileSync(join(root, out), 'utf8')).figures[0]!
      }
      const vertical = [
        '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="120mm" viewBox="0 0 40 120">',
        '  <g fill="none" stroke="#000000" stroke-width="0.35">',
        '    <polygon points="10,10 30,10 30,110 10,110"/>',
        '  </g>',
        '</svg>',
      ].join('\n')
      const clean = await run(vertical, 'clean.json', 'vf-clean')
      expect(clean.checks.deliveryReview).toMatchObject({ status: 'passed', findings: [] })
      expect(clean.checks.deliveryReview?.summary).toBe('交付复核无阻断项。')
      const advisory = await run(svg('<image href="photo.png" width="10" height="10"/>'), 'advisory.json', 'vf-advisory', {
        target_office: 'pct',
        figure_content: { content: 'structure', source: 'photo', purpose: '整体结构图' },
      })
      expect(advisory.checks.deliveryReview?.status).toBe('passed')
      expect(advisory.checks.deliveryReview?.findings).toContainEqual(expect.objectContaining({ check: 'figure-photo', severity: 'advisory' }))
      expect(advisory.checks.deliveryReview?.summary).toContain('提示')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('交付复核同时有阻断与提示项时分别计数', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-mixed-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, null)
    try {
      const svgText = svg('<image href="photo.png" width="10" height="10"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-mixed'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          delivery_review: true,
          figure_content: { content: 'structure', source: 'photo', purpose: '整体结构图' },
          acceptance_out: 'mixed.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(false)
      const record = parseFigureAcceptanceJson(readFileSync(join(root, 'mixed.json'), 'utf8')).figures[0]!
      expect(record.checks.deliveryReview?.status).toBe('failed')
      expect(record.checks.deliveryReview?.summary).toContain('1 条阻断项')
      expect(record.checks.deliveryReview?.summary).toContain('1 条提示')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('只写内容寻址存储、不写副本时仍返回验收引用', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-store-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-store'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: 'case',
        },
      })
      expect(result.isError).toBe(false)
      const acceptance = (result as { value: { acceptance: { ref: string; path?: string } } }).value.acceptance
      expect(acceptance.path).toBeUndefined()
      expect(acceptance.ref).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)
      const stored = await getArtifact(caseDir, acceptance.ref)
      expect(parseFigureAcceptanceJson(stored.text).figures[0]?.artifactRef).toBe(meta.ref)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a case directory outside the work root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-escape-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root, root, undefined, false)
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      const { meta } = await seed(caseDir, root, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-escape'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: '../escape',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('必须是单段路径名')

      const nested = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-nested'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: meta.ref,
          case_id: 'case/nested',
        },
      })
      expect(nested.isError).toBe(true)
      expect(text(nested)).toContain('必须是单段路径名')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('v2 artifact 按 PDIR-G 重算标注与分析检查后写盘', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-v2-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const verificationRequests: ApprovalVerificationRequest[] = []
    const ctx = await ctxWith(root, root, () => ({
      verify: (request) => {
        verificationRequests.push(request)
        return Promise.resolve({
          receiptRef: request.receiptRef,
          issuer: 'host',
          decision: 'approved' as const,
        })
      },
    }))
    try {
      const svgText = svg('<polygon points="10,10 50,10 50,30 10,30" stroke-width="0.5"/>')
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const svgRef: SourceContentRef = {
        ref: (await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text: svgText,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: 'v2-svg',
        })).ref,
        sha256: sha256Hex(svgText),
        mediaType: 'image/svg+xml',
      }
      const geometryText = JSON.stringify({
        figureId: 'fig-1',
        widthMm: 120,
        heightMm: 40,
        elements: [],
        anchors: [],
      })
      const geometryRef: SourceContentRef = {
        ref: (await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text: geometryText,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: 'v2-geometry',
        })).ref,
        sha256: sha256Hex(geometryText),
        mediaType: 'application/json',
      }
      const basePdir: PdirSemantic = {
        document: {
          version: 1,
          caseId: caseDir as CaseId,
          applicationType: 'invention',
          components: [],
          relations: [],
          sources: [],
        },
        figures: [{
          id: 'fig-1' as FigureId,
          number: 1,
          typeId: 'dot.raw',
          views: [],
          components: [],
          relations: [],
          payload: { version: 1, dot: 'digraph {}' },
          annotations: [],
          constraints: [],
          issues: [],
        }],
      }
      const semanticDigest = caseSemanticDigest(basePdir)
      const receiptRef = `figure_review@${'d'.repeat(64)}`
      const pdirValue: PdirSemantic = {
        ...basePdir,
        document: {
          ...basePdir.document,
          semanticConfirmation: { status: 'approved', semanticDigest, approvalReceiptRef: receiptRef },
        },
      }
      const artifact = buildDrawingArtifactV2({
        pdir: pdirValue,
        figureId: 'fig-1' as FigureId,
        styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
        engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
        configDigest: 'e'.repeat(64),
        ruleVersion: '1',
        chain: { checkedSvgSha256: sha256Hex(svgText), deliveredSvgSha256: sha256Hex(svgText) },
        geometryContent: geometryRef,
        supportingEvidence: [svgRef],
      })
      const meta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: serializeDrawingArtifactV2(artifact).text,
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'v2-artifact',
      })
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-v2'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: 'case',
          min_font_mm: 1,
          text_clearance_mm: 0.5,
        },
      })
      expect(result.isError).toBe(false)
      expect(verificationRequests).toEqual([{
        caseDir,
        receiptRef,
        caseId: caseDir as CaseId,
        expected: { scope: 'figure-semantic', semanticDigest },
      }])
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      expect(file.version).toBe(2)
      if (file.version !== 2) throw new Error('expected version 2 acceptance file')
      const record = file.figures[0]!
      expect(record.version).toBe(2)
      expect(record.evidenceGrade).toBe('pdir')
      expect(record.artifactRef).toBe(meta.ref)
      expect(record.checks.renderCheck.status).toBe('passed')
      expect(record.checks.annotationCheck.status).toBe('not_applicable')
      expect(record.checks.analysisComparison.status).toBe('not_assessed')
      expect(record.checks.evidenceCheck.status).toBe('not_applicable')
      expect(record.reviewCriteria).toEqual({ render: { minFontMm: 1 } })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('验收重算按图型净距，不跟随本次调用的 text_clearance_mm', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-'))
    const ctx = await ctxWith(root)
    const caseDir = join(root, 'case')
    mkdirSync(caseDir, { recursive: true })
    try {
      const svgText = svg([
        '<line x1="70" y1="15" x2="90" y2="15" stroke-width="0.25"/>',
        '<text x="80" y="20" font-size="4" text-anchor="middle" fill="#000000" stroke="none">3</text>',
      ].join('\n'))
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const meta = await putV2Artifact(caseDir, svgText)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-clearance'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: 'case',
          text_clearance_mm: 3,
        },
      })
      expect(result.isError).toBe(false)
      const file = parseFigureAcceptanceJson(readFileSync(join(root, 'figure-acceptance.json'), 'utf8'))
      // dot.raw 的判据是 0.5 毫米：2 毫米外的线不该在验收记录里变成净距违规。
      expect(file.figures[0]?.checks.renderCheck.status).toBe('passed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('三项参数缺一即拒绝', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-'))
    const ctx = await ctxWith(root)
    try {
      writeFileSync(join(root, 'fig1.svg'), svg(''))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-missing'),
        name: 'verify_patent_figure',
        arguments: { svg_path: 'fig1.svg', acceptance_out: 'figure-acceptance.json' },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('必须同时给出')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('SVG 字节与 artifact 链不一致时拒绝写盘', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const { meta } = await seed(caseDir, root, svg(''))
      writeFileSync(join(root, 'fig1.svg'), svg('<line x1="1" y1="1" x2="5" y2="5"/>'))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-svg'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('都不一致')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('短摘要 ref 与伪装成 v2 的 legacy artifact 都被拒', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('')
      const { artifact, meta } = await seed(caseDir, root, svgText)
      const short = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-short'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: `drawing_artifact@${'a'.repeat(12)}`,
          case_id: caseDir,
        },
      })
      expect(short.isError).toBe(true)
      expect(text(short)).toContain('64 位')

      const v2 = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: JSON.stringify({ ...artifact, version: 2 }),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'figure-run-2',
      })
      expect(v2.ref).not.toBe(meta.ref)
      const unknown = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-v2'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: v2.ref,
          case_id: caseDir,
        },
      })
      expect(unknown.isError).toBe(true)
      expect(text(unknown)).toContain('pdir 必须是 JSON 对象')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('rejects a missing artifact and malformed artifact JSON', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-bad-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('')
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-missing-artifact'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: `drawing_artifact@${'a'.repeat(64)}`,
          case_id: caseDir,
        },
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('不存在')

      for (const [body, message] of [
        ['{', '不是合法 JSON'],
        ['[]', '必须是 JSON 对象'],
        ['{"version":1}', '不可用于验收'],
      ] as const) {
        const meta = await putArtifact(caseDir, {
          name: 'drawing_artifact',
          text: body,
          stageId: 'generate_patent_figure',
          manifestId: 'patent_figure',
          runId: `run-bad-${body.length}`,
        })
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`vf-accept-bad-${body.length}`),
          name: 'verify_patent_figure',
          arguments: {
            svg_path: 'fig1.svg',
            acceptance_out: 'figure-acceptance.json',
            artifact_ref: meta.ref,
            case_id: caseDir,
          },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain(message)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a stored artifact alias whose canonical ref differs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-alias-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('')
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const { artifact } = await seed(caseDir, root, svgText)
      const meta = await putArtifact(caseDir, {
        name: 'drawing_artifact',
        text: JSON.stringify({ ...artifact, artifactRef: `drawing_artifact@${'f'.repeat(64)}` }),
        stageId: 'generate_patent_figure',
        manifestId: 'patent_figure',
        runId: 'alias',
      })
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-alias'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: meta.ref,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('完整摘要与内容不符')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a patent_type that conflicts with the artifact application type', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-type-conflict-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const artifactRefValue = await seedV2Artifact(caseDir, root, svg(''), 'not json')
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-type-conflict'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: artifactRefValue,
          case_id: caseDir,
          patent_type: 'utility_model',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('申请类型冲突')
      expect(existsSync(join(root, 'figure-acceptance.json'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects figure_content conflicting with the v2 artifact content and reuses it when omitted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-content-conflict-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      writeFileSync(join(root, 'fig1.svg'), svgText)
      const artifactRefValue = (await putV2Artifact(caseDir, svgText, {
        content: 'structure',
        source: 'vector',
        purpose: '整体结构图',
      })).ref
      const matching = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-content-match'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: artifactRefValue,
          case_id: caseDir,
          figure_content: { content: 'structure', source: 'vector', purpose: '整体结构图' },
        },
      })
      expect(matching.isError).toBe(false)
      const omitted = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-content-omitted'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: artifactRefValue,
          case_id: caseDir,
        },
      })
      expect(omitted.isError).toBe(false)
      const conflicts = [
        { content: 'circuit', source: 'vector', purpose: '整体结构图' },
        { content: 'structure', source: 'photo', purpose: '整体结构图' },
        { content: 'structure', source: 'vector', purpose: '另一用途' },
        { content: 'structure', source: 'vector', purpose: '整体结构图', photoExceptionConfirmed: true },
      ]
      for (const [index, figureContent] of conflicts.entries()) {
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`vf-content-conflict-${String(index)}`),
          name: 'verify_patent_figure',
          arguments: {
            svg_path: 'fig1.svg',
            artifact_ref: artifactRefValue,
            case_id: caseDir,
            figure_content: figureContent,
          },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('冲突')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an unparsable PDIR-G when writing v2 acceptance', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-accept-v2-bad-'))
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await ctxWith(root)
    try {
      const svgText = svg('')
      const artifactRefValue = await seedV2Artifact(caseDir, root, svgText, 'not json')
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-accept-v2-bad'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          acceptance_out: 'figure-acceptance.json',
          artifact_ref: artifactRefValue,
          case_id: caseDir,
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('无法重算验收检查')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

})

describe('verify_patent_figure managed scope', () => {
  it('writes acceptance and its candidate only through the managed port', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-managed-'))
    const port = createMemoryFigurePort()
    const seedScope = port.scopeFor({ action: 'figure.seed' })
    const svgText = svg('<line x1="1" y1="1" x2="5" y2="5"/>')
    const seeded = await seedManagedPdirArtifact(port, seedScope, svgText)
    writeFileSync(join(root, 'fig1.svg'), svgText)
    const writeScope = port.scopeFor({ action: 'figure.verify', restrictionGeneration: 2 })
    const ctx = await ctxWith(root, root, undefined, true, {
      resolveManagedScope: async () => writeScope,
      approvalsForScope: () => undefined,
    })
    try {
      const sourceReader = readManagedFigureSource(writeScope)
      const artifactText = (await port.artifacts.getArtifact(seeded.artifactRef)).text
      await expect(sourceReader({
        ref: seeded.artifactRef,
        sha256: sha256Hex(artifactText),
        mediaType: 'application/json',
      })).resolves.toBe(artifactText)
      await expect(sourceReader({
        ref: `figure-sources/${seeded.svgSha256}.svg`,
        sha256: seeded.svgSha256,
        mediaType: 'image/svg+xml',
      })).resolves.toBe(svgText)
      await expect(sourceReader({
        ref: 'figure-sources/missing.svg',
        sha256: 'f'.repeat(64),
        mediaType: 'image/svg+xml',
      })).resolves.toBeUndefined()

      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-managed-write'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: seeded.artifactRef,
          case_id: String(writeScope.matterId),
        },
      })
      expect(result.isError).toBe(false)
      const acceptance = (result as {
        value: { acceptance: { ref: string; path?: string; artifactRef: string } }
      }).value.acceptance
      expect(acceptance.path).toBeUndefined()
      expect(acceptance.artifactRef).toBe(seeded.artifactRef)
      expect(existsSync(join(root, 'artifacts'))).toBe(false)
      expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([seeded.artifactRef, 'figure:acceptance'])

      const withoutCaseId = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-managed-bound-without-case-id'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: seeded.artifactRef,
        },
      })
      expect(withoutCaseId.isError).toBe(true)
      expect(text(withoutCaseId)).toContain('case_id')
      expect(existsSync(join(root, 'artifacts'))).toBe(false)

      const stored = await port.artifacts.getArtifact(acceptance.ref)
      expect(parseFigureAcceptanceJson(stored.text).case.caseId).toBe(String(writeScope.matterId))
      const scopedRead = await createScopedAcceptanceArtifactReader(
        port.artifacts,
        readManagedFigureSource(writeScope),
      ).read({ caseDir: root, acceptanceRef: acceptance.ref })
      expect(scopedRead.record.artifactRef).toBe(seeded.artifactRef)

      const mergedScope = port.scopeFor({ action: 'figure.verify.merge' })
      const merged = await executeToolFixture(await ctxWith(root, root, undefined, true, {
        resolveManagedScope: async () => mergedScope,
      }), {
        signal,
        callId: ToolCallId('vf-managed-merge'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: seeded.artifactRef,
          case_id: String(mergedScope.matterId),
          parent_acceptance_ref: acceptance.ref,
        },
      })
      expect(merged.isError).toBe(false)
      expect(port.candidateCalls.at(-1)?.inputRefs).toEqual([
        seeded.artifactRef,
        acceptance.ref,
        'figure:acceptance',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a mismatched matter, readable copy path, and legacy v1 artifact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-managed-reject-'))
    const port = createMemoryFigurePort()
    const seedScope = port.scopeFor({ action: 'figure.seed' })
    const svgText = svg('')
    const seeded = await seedManagedPdirArtifact(port, seedScope, svgText)
    writeFileSync(join(root, 'fig1.svg'), svgText)
    const writeScope = port.scopeFor({ action: 'figure.verify' })

    const digest = seeded.svgSha256
    const legacy = buildLegacyDrawingArtifact({
      caseId: brandString<CaseId>(String(writeScope.matterId)),
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      inputContent: { ref: 'figure-sources/legacy-input.json', sha256: digest, mediaType: 'application/json' },
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
      styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      figureSourceDigest: digest,
      configDigest: 'e'.repeat(64),
      ruleVersion: '1',
      checkedSvgSha256: digest,
      deliveredSvgSha256: digest,
    })
    const legacyRef = (await port.artifacts.putContentAddressed(
      'drawing_artifact',
      serializeLegacyArtifact(legacy).text,
    )).ref

    const ctx = await ctxWith(root, root, undefined, true, {
      resolveManagedScope: async () => writeScope,
    })
    try {
      const mismatch = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-managed-mismatch'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: seeded.artifactRef,
          case_id: 'matter_ffffffffffffffffffffffffffffffff',
        },
      })
      expect(mismatch.isError).toBe(true)
      expect(text(mismatch)).toContain('不一致')

      const copy = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-managed-copy'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: seeded.artifactRef,
          case_id: String(writeScope.matterId),
          acceptance_out: 'figure-acceptance.json',
        },
      })
      expect(copy.isError).toBe(true)
      expect(text(copy)).toContain('acceptance_out')

      const v1 = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('vf-managed-v1'),
        name: 'verify_patent_figure',
        arguments: {
          svg_path: 'fig1.svg',
          artifact_ref: legacyRef,
          case_id: String(writeScope.matterId),
        },
      })
      expect(v1.isError).toBe(true)
      expect(text(v1)).toContain('PDIR v2')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
