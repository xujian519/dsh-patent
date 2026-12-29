import { describe, expect, it, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { FigureCapabilityError } from '@deepseek-ai/dsh-patent-core'
import type {
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureVerificationResult,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { InkscapeExportSpec } from '../src/figure/inkscape-renderer.ts'
import { officeProfile } from '../src/figure/office-profile.ts'
import { buildSubmissionPage } from '../src/figure/submission-page.ts'
import { createAssemblePatentFiguresTool } from '../src/tool/assemble-patent-figures.ts'
import type { AssemblePatentFiguresDeps, AssemblePatentFiguresOutput } from '../src/tool/assemble-patent-figures.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

/** 工具执行结果里的可见文本。 */
function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/** 把路径列表转成拼版输入；图号按顺序从 1 连续。 */
function figures(paths: readonly string[]): { path: string; figure_number: number }[] {
  return paths.map((path, index) => ({ path, figure_number: index + 1 }))
}

/** 建一个只挂了拼版工具的运行时。 */
async function ctxWith(cwd: string, deps: AssemblePatentFiguresDeps = {}, useDefaultGate = false): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createAssemblePatentFiguresTool({
    cwd,
    ...(useDefaultGate ? {} : { figureAssembleGate: 'warn' as const }),
    ...deps,
  }))
  return ctx
}

/** 读取即失败的附图能力提供方：验收记录不可读。 */
function unavailable(): FigureCapabilityProviders {
  return {
    artifacts: { read: () => Promise.reject(new FigureCapabilityError('artifact-unreadable', '验收文件缺失')) },
    verification: { verify: () => Promise.reject(new Error('unreachable')) },
    approvals: { verify: () => Promise.reject(new Error('unreachable')) },
  }
}

/** 五项检查全部通过的验收报告。 */
function passedChecks(): FigureChecks {
  const report = (): FigureCheckReport => ({ status: 'passed', findings: [], assessmentIssues: [], summary: 'passed' })
  return {
    renderCheck: report(),
    annotationCheck: report(),
    analysisComparison: report(),
    reproducibilityCheck: report(),
    evidenceCheck: { ...report(), objects: [] },
  }
}

/** 验收通过的能力提供方：验收记录指向源图摘要匹配的 PDIR v2 artifact。 */
function healthy(sourcePath: string): FigureCapabilityProviders {
  const digest = createHash('sha256').update(readFileSync(sourcePath)).digest('hex')
  const artifact = {
    version: 2,
    caseId: 'case-1' as never,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    pdir: {
      document: { version: 1, caseId: 'case-1' as never, applicationType: 'invention', components: [], relations: [], sources: [] },
      figures: [],
    },
    supportingEvidence: [{ ref: 'figure.svg', sha256: digest, mediaType: 'image/svg+xml' }],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: 'a'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'b'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    digests: {
      caseSourceDigest: 'c'.repeat(64),
      caseSemanticDigest: 'd'.repeat(64),
      figureSourceDigest: 'e'.repeat(64),
      configDigest: 'f'.repeat(64),
      environmentDigest: '0'.repeat(64),
      artifactDigest: '1'.repeat(64),
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: digest, deliveredSvgSha256: digest },
  } satisfies VersionedDrawingArtifact
  const acceptanceRef = `figure_acceptance@${'2'.repeat(64)}`
  return {
    artifacts: {
      read: () => Promise.resolve({
        acceptanceRef,
        acceptance: {} as never,
        record: {
          version: 1,
          scope: 'figure',
          recordDigest: '3'.repeat(64),
          generatedBy: { tool: 'fixture', version: '1' },
          artifactRef: `drawing_artifact@${'4'.repeat(64)}`,
          artifactDigest: artifact.digests.artifactDigest,
          checks: passedChecks(),
          manualReview: { status: 'approved', approvalReceiptRef: `figure_review@${'5'.repeat(64)}` },
        },
        artifactRef: `drawing_artifact@${'4'.repeat(64)}`,
        artifact,
      }),
    },
    verification: {
      verify: () => Promise.resolve({
        checks: passedChecks(),
        consistent: true,
        issues: [],
      } satisfies FigureVerificationResult),
    },
    approvals: {
      verify: () => Promise.resolve({
        receiptRef: `figure_review@${'5'.repeat(64)}`,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    },
  }
}

/** 一张竖向图形。 */
function portrait(number = 1): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150">
  <text x="10" y="20" font-size="3.5">${String(number)}</text>
</svg>`
}

describe('assemble_patent_figures', () => {
  it('所级纸面净距下限按目标法域解析，并在超限时进入提示', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const offices: string[] = []
    const ctx = await ctxWith(cwd, {
      resolvePaperGapMinMm: async (office) => {
        offices.push(office)
        return 999
      },
    })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150">
  <line x1="20" y1="20" x2="40" y2="20" data-dsh-role="leader" data-annotation-id="a1" stroke="#000000"/>
  <text x="42" y="20" font-size="3.5" data-annotation-id="a1">1</text>
</svg>`)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-gap'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', target_office: 'uspto', abstract_figure: 1 },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(offices).toEqual(['uspto'])
      expect(value.warnings.join('\n')).toContain('小于下限 999')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('require 门禁下缺验收引用时拒绝，并给出补验收路径', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { figureAssembleGate: 'require' })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-require'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('拼版需要案件级 acceptance_ref')
      expect(text(result)).toContain('verify_patent_figure')
      expect(existsSync(join(cwd, 'out', 'figure-sheet-1.svg'))).toBe(false)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('warn 门禁下缺验收引用时产出并标记降级', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-warn'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.degraded).toBe(true)
      expect(value.warnings.join('\n')).toContain('降级产出')
      expect(text(result)).toContain('不得作为正式可提交交付')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('acceptance_ref 已给但能力未接线时 require 报 setup_required', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { figureAssembleGate: 'require', workRoot: '.' })
    try {
      mkdirSync(join(cwd, 'case-1'))
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-setup'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'case-1',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('部署未发布 patentFigureCapabilities')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('缺省门禁按 require 拒绝缺验收引用的输入', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, {}, true)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-default-gate'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('拼版需要案件级 acceptance_ref')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('warn 门禁下无法定位案卷目录时产出并标记降级', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-case-warn'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'missing-case',
        },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.degraded).toBe(true)
      expect(value.warnings.join('\n')).toContain('必须能解析案卷目录')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('warn 门禁下能力未接线时产出并标记降级', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { workRoot: '.' })
    try {
      mkdirSync(join(cwd, 'case-1'))
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-setup-warn'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'case-1',
        },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.degraded).toBe(true)
      expect(value.warnings.join('\n')).toContain('patentFigureCapabilities')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('require 门禁下验收通过时正常产出', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    try {
      mkdirSync(join(cwd, 'case-1'))
      const svgPath = join(cwd, 'fig1.svg')
      writeFileSync(svgPath, portrait(1))
      const ctx = await ctxWith(cwd, {
        figureAssembleGate: 'require',
        workRoot: '.',
        figureCapabilities: () => healthy(svgPath),
      })
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-ok'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'2'.repeat(64)}`,
          case_id: 'case-1',
        },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.degraded).toBe(false)
      expect(value.warnings).toEqual([])
      expect(existsSync(join(cwd, 'out', 'figure-sheet-1.svg'))).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('案号不是单段目录名时拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-bad-case'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: '../evil',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('案号')
      expect(text(result)).toContain('不可用')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('require 门禁下无法定位案卷目录时拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { figureAssembleGate: 'require' })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-case'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'missing-case',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('必须能解析案卷目录')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('require 门禁下任一图验收未通过时拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { figureAssembleGate: 'require', workRoot: '.', figureCapabilities: unavailable })
    try {
      mkdirSync(join(cwd, 'case-1'))
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rejected'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'case-1',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('图 1 验收未通过')
      expect(existsSync(join(cwd, 'out', 'figure-sheet-1.svg'))).toBe(false)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('warn 门禁下任一图验收未通过时产出并标记降级', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { workRoot: '.', figureCapabilities: unavailable })
    try {
      mkdirSync(join(cwd, 'case-1'))
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-degraded'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg']),
          output_dir: 'out',
          acceptance_ref: `figure_acceptance@${'a'.repeat(64)}`,
          case_id: 'case-1',
        },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.degraded).toBe(true)
      expect(value.warnings.join('\n')).toContain('图 1 验收未通过')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('图号不连续或与数组顺序不符时拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), portrait(2))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-order'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: [{ path: 'fig1.svg', figure_number: 2 }, { path: 'fig2.svg', figure_number: 1 }],
          output_dir: 'out',
        },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('figure_number 必须是 1')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('默认一页一幅：按图号顺序出页，图号在页内，图内不画页码', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), portrait(2))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af1'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg', 'fig2.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages).toHaveLength(2)
      expect(value.pages.map(page => page.captions)).toEqual([['图1'], ['图2']])
      expect(value.pages.map(page => page.figureNumbers)).toEqual([[1], [2]])
      expect(value.pages[0]?.path).toBe(join('out', 'figure-sheet-1.svg'))
      const first = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      const second = readFileSync(join(cwd, 'out', 'figure-sheet-2.svg'), 'utf8')
      expect(first).toContain('>图1</text>')
      expect(second).toContain('>图2</text>')
      expect(first).not.toContain('sheet-number')
      expect(second).not.toContain('sheet-number')
      expect(text(result)).toContain('图内不画页码')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('figures_per_sheet=2 时纵向拼两幅到同一页', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), portrait(2))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af2'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg', 'fig2.svg']), output_dir: 'out', figures_per_sheet: 2, caption_font_mm: 5, caption_gap_mm: 2 },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages).toHaveLength(1)
      expect(value.pages[0]?.figureNumbers).toEqual([1, 2])
      expect(value.pages[0]?.captions).toEqual(['图1', '图2'])
      const sheet = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      expect(sheet).toContain('>图1</text>')
      expect(sheet).toContain('>图2</text>')
      expect(sheet).toContain('font-size="5"')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('PCT 单幅按该法域写法不标图号', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af3'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', target_office: 'pct' },
      })
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.captions).toEqual([])
      expect(readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')).not.toContain('data-dsh-role="caption"')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('输入已自带图号时不重复标注', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const captioned = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150">
  <metadata data-dsh-caption="图1"/>
  <text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1</text>
</svg>`
      writeFileSync(join(cwd, 'fig1.svg'), captioned)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af4'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out' },
      })
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.captions).toEqual([])
      expect(value.pages[0]?.visibleFigureNumbers).toEqual([1])
      const sheet = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      expect(sheet.match(/图1/g)).toHaveLength(1)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('注释里的图号 metadata 不算源图自带图号，按期望图号补标', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const commented = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150">
  <!-- <metadata data-dsh-caption="图9"/> -->
  <text x="10" y="20" font-size="3.5">1</text>
</svg>`
      writeFileSync(join(cwd, 'fig1.svg'), commented)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-commented-caption'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.captions).toEqual(['图1'])
      expect(value.pages[0]?.visibleFigureNumbers).toEqual([1])
      const sheet = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      expect(sheet).toContain('>图1</text>')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('文字转路径的自带图号不重复标注或残留到摘要附图', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const outlined = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150">
  <metadata data-dsh-caption="图1"/>
  <path aria-label="图1" d="M 45 130 h 10 v 4 h -10 z"/>
  <path d="M 20 20 h 20 v 20 h -20 z"/>
</svg>`
      writeFileSync(join(cwd, 'fig1.svg'), outlined)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-outlined-caption'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', abstract_figure: 1 },
      })
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.captions).toEqual([])
      expect(value.pages[0]?.visibleFigureNumbers).toEqual([1])
      expect(value.abstractFigure).toBeDefined()
      const sheet = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      expect(sheet.match(/data-dsh-role="caption"/g)).toBeNull()
      expect(sheet.match(/aria-label="图1"/g)).toHaveLength(1)
      const abstract = readFileSync(join(cwd, 'out', 'abstract-figure.svg'), 'utf8')
      expect(abstract).not.toContain('aria-label="图1"')
      expect(abstract).not.toContain('data-dsh-caption')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('源图自带图号与期望图号不一致、重复或图1A/1B 时拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const bads = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图7</text></svg>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1</text><text x="30" y="145" text-anchor="middle" data-dsh-role="caption">图1</text></svg>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1A</text></svg>',
      ]
      for (const [index, bad] of bads.entries()) {
        writeFileSync(join(cwd, 'bad.svg'), bad)
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`af-bad-${String(index)}`),
          name: 'assemble_patent_figures',
          arguments: { figures: figures(['bad.svg']), output_dir: 'out' },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('与期望图号')
      }
      // 单幅 PCT 不标图号：源图自带可见图号同样拒绝。
      writeFileSync(join(cwd, 'bad.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1</text></svg>')
      const pct = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-bad-pct'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['bad.svg']), output_dir: 'out', target_office: 'pct' },
      })
      expect(pct.isError).toBe(true)
      expect(text(pct)).toContain('本幅不标图号')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('输出页携带实际可见图号范围，summary 摘要附图去掉源图可见图号', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const captioned = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1</text></svg>'
      writeFileSync(join(cwd, 'fig1.svg'), captioned)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-visible'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', abstract_figure: 1 },
      })
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.visibleFigureNumbers).toEqual([1])
      const abstract = readFileSync(join(cwd, 'out', 'abstract-figure.svg'), 'utf8')
      expect(abstract).not.toContain('data-dsh-role="caption"')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('摘要附图：40×60 版心，按字号核算缩略后字高', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, { minCharHeightMm: 2 })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af5'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', abstract_figure: 1, body_font_size: 3.5 },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.abstractFigure?.pageScale).toBeCloseTo(0.4, 6)
      expect(value.abstractFigure?.charHeightMm).toBeCloseTo(0.98, 6)
      const abstractPath = join(cwd, 'out', 'abstract-figure.svg')
      expect(existsSync(abstractPath)).toBe(true)
      const abstract = readFileSync(abstractPath, 'utf8')
      expect(abstract).toContain('width="40mm" height="60mm"')
      expect(abstract).not.toContain('sheet-number')
      expect(value.warnings.join('\n')).toContain('摘要附图：')
      expect(text(result)).toContain('摘要附图：')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('摘要附图号越界时报 invalid_tool_input', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      for (const abstractFigure of [0, 2]) {
        const result = await executeToolFixture(ctx, {
          signal,
          callId: ToolCallId(`af-bad-${String(abstractFigure)}`),
          name: 'assemble_patent_figures',
          arguments: { figures: figures(['fig1.svg']), output_dir: 'out', abstract_figure: abstractFigure },
        })
        expect(result.isError).toBe(true)
        expect(text(result)).toContain('abstract_figure 必须是 1–1 的图序')
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('导出 PDF：逐页交给导出端口，结果带回 PDF 路径', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const seen: InkscapeExportSpec[] = []
    const ctx = await ctxWith(cwd, {
      exportFigure: (spec) => {
        seen.push(spec)
        writeFileSync(spec.outcomePath, '%PDF-1.4')
        return Promise.resolve({ ok: true })
      },
    })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), portrait(2))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af6'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg', 'fig2.svg']), output_dir: 'out', export_pdf: true },
      })
      expect(result.isError).toBe(false)
      expect(seen.map(spec => spec.format)).toEqual(['pdf', 'pdf'])
      expect(seen.map(spec => spec.outcomePath)).toEqual([
        join(cwd, 'out', 'figure-sheet-1.pdf'),
        join(cwd, 'out', 'figure-sheet-2.pdf'),
      ])
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.pages[0]?.pdfPath).toContain('figure-sheet-1.pdf')
      expect(existsSync(join(cwd, 'out', 'figure-sheet-2.pdf'))).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('未接线导出端口时 export_pdf 报 setup_required', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af7'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', export_pdf: true },
      })
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('expected setup failure')
      expect(result.error.info?.code).toBe('setup_required')
      expect(text(result)).toContain('导出 PDF 需要本机 Inkscape')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('导出失败时报 tool_execution_failed 并点名页序', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, {
      exportFigure: () => Promise.resolve({ ok: false, code: 'render_failed', error: 'Inkscape 退出码 1' }),
    })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af8'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', export_pdf: true },
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('导出第 1 页 PDF 失败')
      expect(text(result)).toContain('Inkscape 退出码 1')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('文件缺失或不是 SVG 时点名具体输入', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const missing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af9'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['nope.svg']), output_dir: 'out' },
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('SVG 文件不存在')

      writeFileSync(join(cwd, 'bad.svg'), 'not svg')
      const bad = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af10'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['bad.svg']), output_dir: 'out' },
      })
      expect(bad.isError).toBe(true)
      expect(text(bad)).toContain('附图不是可落版的 SVG：bad.svg')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('未给 output_dir 时写到部署默认目录；部署默认也缺省时写到工作目录', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const withDefault = await ctxWith(cwd, { defaultOutputDir: join(cwd, 'default-out') })
      const first = await executeToolFixture(withDefault, {
        signal,
        callId: ToolCallId('af-default-dir'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']) },
      })
      expect(first.isError).toBe(false)
      expect(existsSync(join(cwd, 'default-out', 'figure-sheet-1.svg'))).toBe(true)

      const plain = await ctxWith(cwd)
      const second = await executeToolFixture(plain, {
        signal,
        callId: ToolCallId('af-cwd'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']) },
      })
      expect(second.isError).toBe(false)
      expect(existsSync(join(cwd, 'figure-sheet-1.svg'))).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('未注入 cwd 时以进程工作目录为基准（绝对输入与输出不受影响）', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const tool = createAssemblePatentFiguresTool({ figureAssembleGate: 'warn' })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const ctx = trackContext(new Context())
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.tools.register(tool)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-no-cwd'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures([join(cwd, 'fig1.svg')]),
          output_dir: join(cwd, 'out'),
        },
      })
      expect(result.isError).toBe(false)
      expect(existsSync(join(cwd, 'out', 'figure-sheet-1.svg'))).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('单幅缩得过小时把拼版提示带回结果', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'tiny.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><g/></svg>')
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-tiny'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['tiny.svg']), output_dir: 'out' },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.warnings.join('\n')).toContain('放大被限制在 4 倍')
      expect(text(result)).toContain('## 提示')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('未给字号时摘要附图只缩放，已带图号的源另给提示', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const captioned = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="150mm" viewBox="0 0 100 150"><metadata data-dsh-caption="图1"/><text x="50" y="145" text-anchor="middle" data-dsh-role="caption">图1</text></svg>'
      writeFileSync(join(cwd, 'fig1.svg'), captioned)
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-abstract-no-font'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', abstract_figure: 1 },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      expect(value.abstractFigure?.charHeightMm).toBeUndefined()
      expect(value.warnings.join('\n')).toContain('已带图号或已落版')
      expect(text(result)).toContain('摘要附图：out/abstract-figure.svg')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('导出失败且 Inkscape 缺失时报 setup_required', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd, {
      exportFigure: () => Promise.resolve({ ok: false, code: 'not_installed', error: 'Inkscape 未安装' }),
    })
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-pdf-missing'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', export_pdf: true },
      })
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('expected setup failure')
      expect(result.error.info?.code).toBe('setup_required')
      expect(text(result)).toContain('Inkscape 未安装')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('方向不一致或每页页数非法时拒绝拼版', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const landscape = '<svg xmlns="http://www.w3.org/2000/svg" width="150mm" height="100mm" viewBox="0 0 150 100"><g/></svg>'
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), landscape)
      const mismatch = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af11'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg', 'fig2.svg']), output_dir: 'out', figures_per_sheet: 2 },
      })
      expect(mismatch.isError).toBe(true)
      expect(text(mismatch)).toContain('方向不一致')

      const badCount = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af12'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['fig1.svg']), output_dir: 'out', figures_per_sheet: 3 },
      })
      expect(badCount.isError).toBe(true)
      expect(text(badCount)).toContain('"figures_per_sheet" must be one of [1,2]')

      const empty = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af13'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures([]), output_dir: 'out' },
      })
      expect(empty.isError).toBe(true)
      expect(text(empty)).toContain('figures 不能为空')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('拒绝已落版 A4 页与摘要视图作为拼版输入，避免整页再缩、重复图号与裁边', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const page = buildSubmissionPage({
        drawingSvg: portrait(1),
        profile: officeProfile('cnipa'),
        caption: '图1',
      })
      writeFileSync(join(cwd, 'page.svg'), page.svg)
      const laid = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-laid'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['page.svg']), output_dir: 'out', abstract_figure: 1 },
      })
      expect(laid.isError).toBe(true)
      expect(text(laid)).toContain('已落版的主图页')
      expect(text(laid)).toContain('双重缩放')
      expect(existsSync(join(cwd, 'out', 'figure-sheet-1.svg'))).toBe(false)

      writeFileSync(join(cwd, 'abstract.svg'), [
        '<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="60mm" viewBox="0 0 40 60">',
        '  <!-- 摘要附图：40×60 毫米版心，不画图号与页码 -->',
        '  <g/>',
        '</svg>',
      ].join('\n'))
      const abstractInput = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-laid-abstract'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['abstract.svg']), output_dir: 'out' },
      })
      expect(abstractInput.isError).toBe(true)
      expect(text(abstractInput)).toContain('已落版的摘要视图')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('rotate_deg 与单幅落版共享口径：270 图顶朝左且适配，90 给出方向提示，非法值拒绝', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      const wide = '<svg xmlns="http://www.w3.org/2000/svg" width="400mm" height="100mm" viewBox="0 0 400 100"><g/></svg>'
      const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="800mm" viewBox="0 0 100 800"><g/></svg>'
      writeFileSync(join(cwd, 'wide.svg'), wide)
      writeFileSync(join(cwd, 'tall.svg'), tall)
      const plain = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rot-0'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['wide.svg']), output_dir: 'out' },
      })
      expect(plain.isError).toBe(false)
      const plainValue = (plain as { value: AssemblePatentFiguresOutput }).value
      expect(plainValue.pages[0]?.layouts[0]?.rotationDeg).toBe(0)
      expect(plainValue.pages[0]!.layouts[0]!.placedWidthMm).toBeGreaterThan(plainValue.pages[0]!.layouts[0]!.placedHeightMm)

      const leftFacing = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rot-270'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['wide.svg']), output_dir: 'out', rotate_deg: 270, abstract_figure: 1 },
      })
      expect(leftFacing.isError).toBe(false)
      const leftValue = (leftFacing as { value: AssemblePatentFiguresOutput }).value
      const pageLayout = leftValue.pages[0]!.layouts[0]!
      expect(pageLayout.rotationDeg).toBe(270)
      expect(pageLayout.placedHeightMm).toBeGreaterThan(pageLayout.placedWidthMm)
      expect(pageLayout.placedWidthMm).toBeLessThanOrEqual(pageLayout.areaWidthMm)
      expect(pageLayout.placedHeightMm).toBeLessThanOrEqual(pageLayout.areaHeightMm)
      expect(leftValue.abstractFigure?.layout.rotationDeg).toBe(270)
      expect(leftValue.abstractFigure?.layout.pagePolicy).toBe('abstract-box')
      expect(leftValue.warnings.join('\n')).not.toContain('图顶朝右')
      const abstractSvg = readFileSync(join(cwd, 'out', 'abstract-figure.svg'), 'utf8')
      expect(abstractSvg).toContain('rotate(270)')
      expect(abstractSvg).not.toContain('sheet-number')

      const wrongWay = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rot-90'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['wide.svg']), output_dir: 'out', rotate_deg: 90, abstract_figure: 1 },
      })
      expect(wrongWay.isError).toBe(false)
      expect(text(wrongWay)).toContain('图顶朝右')
      expect(text(wrongWay)).toContain('摘要附图：顺时针 90°')

      const tallPage = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rot-tall'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['tall.svg']), output_dir: 'out' },
      })
      expect(tallPage.isError).toBe(false)
      const tallLayout = (tallPage as { value: AssemblePatentFiguresOutput }).value.pages[0]!.layouts[0]!
      expect(tallLayout.placedHeightMm).toBeLessThanOrEqual(tallLayout.areaHeightMm)
      expect(tallLayout.placedWidthMm).toBeLessThan(tallLayout.areaWidthMm)
      expect(tallLayout.placedHeightMm).toBeCloseTo(tallLayout.areaHeightMm, 6)

      const invalid = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-rot-bad'),
        name: 'assemble_patent_figures',
        arguments: { figures: figures(['wide.svg']), output_dir: 'out', rotate_deg: 45 },
      })
      expect(invalid.isError).toBe(true)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('拼版页与摘要逐幅记录布局摘要和原图引用，策略区分 packed-sheet 与 abstract-box', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-assemble-'))
    const ctx = await ctxWith(cwd)
    try {
      writeFileSync(join(cwd, 'fig1.svg'), portrait(1))
      writeFileSync(join(cwd, 'fig2.svg'), portrait(2))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('af-layouts'),
        name: 'assemble_patent_figures',
        arguments: {
          figures: figures(['fig1.svg', 'fig2.svg']),
          output_dir: 'out',
          figures_per_sheet: 2,
          abstract_figure: 1,
          body_font_size: 3.5,
        },
      })
      expect(result.isError).toBe(false)
      const value = (result as { value: AssemblePatentFiguresOutput }).value
      const layouts = value.pages[0]!.layouts
      expect(layouts).toHaveLength(2)
      expect(layouts.map(layout => layout.role)).toEqual(['main-page', 'main-page'])
      expect(layouts.map(layout => layout.pagePolicy)).toEqual(['packed-sheet', 'packed-sheet'])
      expect(layouts.map(layout => layout.captionRole)).toEqual(['page', 'page'])
      expect(layouts.map(layout => layout.sourceRef)).toEqual([
        expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
        expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      ])
      expect(layouts[0]?.sourceRef).not.toBe(layouts[1]?.sourceRef)
      expect(layouts[0]?.layoutDigest).not.toBe(layouts[1]?.layoutDigest)
      const abstractLayout = value.abstractFigure?.layout
      expect(abstractLayout).toBeDefined()
      expect(abstractLayout).toMatchObject({
        role: 'abstract-view',
        pagePolicy: 'abstract-box',
        captionRole: 'none',
        rotationDeg: 0,
      })
      expect(abstractLayout?.sourceRef).toBe(layouts[0]?.sourceRef)
      expect(abstractLayout?.layoutDigest).not.toBe(layouts[0]?.layoutDigest)
      expect(abstractLayout?.pageWidthMm).toBe(40)
      expect(abstractLayout?.pageHeightMm).toBe(60)
      expect(abstractLayout?.sourceWidthMm).toBe(100)
      expect(abstractLayout?.sourceHeightMm).toBe(150)
      expect(abstractLayout?.placedWidthMm).toBeLessThanOrEqual(40)
      expect(abstractLayout?.placedHeightMm).toBeLessThanOrEqual(60)
      const sheetSvg = readFileSync(join(cwd, 'out', 'figure-sheet-1.svg'), 'utf8')
      expect(sheetSvg).not.toContain('sheet-number')
      expect(sheetSvg.match(/data-dsh-role="caption"/g)).toHaveLength(2)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
