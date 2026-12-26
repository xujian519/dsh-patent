/**
 * `review_patent_application` 工具：把权利要求形式检查与说明书合规检查汇总成一份
 * 带定位、原文与法条依据的评审报告。
 *
 * 工具只做输入归一化、调用汇总层、排序编号与渲染；规则本身由 `claim_lint` 与
 * `validate_specification` 决定，本工具不新增规则。
 * @module @deepseek-ai/dsh-patent-tools/tool/review-patent-application
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  type PatentType,
  type TechDomain,
} from '@deepseek-ai/dsh-patent-core'
import {
  callCwd,
  type ToolCwdResolver,
} from '@deepseek-ai/dsh-patent-core-host'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { EVALUATED_TEXT_SCHEMA, renderEvaluatedTexts } from '../internal/evaluated-input.ts'
import { aggregateReviewFindings } from '../review/aggregate.ts'
import { buildReviewReport } from '../review/report.ts'
import type { FigureFormEvidence } from '../review/figure-findings.ts'
import type {
  ReviewReport,
  ReviewReportFindingView,
  ReviewReportView,
} from '../review/types.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import { charHeightFromFontSizeMm, NON_BODY_TEXT_ROLES } from '../figure/submission-page.ts'
import { GLYPH_ASCENT_RATIO, GLYPH_DESCENT_RATIO } from '../figure/primitives/glyph-box.ts'
import { FIGURE_FORM_EVIDENCE_SCHEMA } from './internal/figure-schemas.ts'
import { readSvgInput } from './internal/svg-input.ts'
import { checkFigureRendering } from '../figure/render-check.ts'
import type { RenderCheckReport } from '../figure/render-check.ts'
import { RENDER_CURVE_TOLERANCE_MM } from '../figure/render-check-findings.ts'
import { quadCorners, scanSvg, textQuad } from '../figure/render-check-scan.ts'

/** `review_patent_application` 的入参。 */
export type ReviewPatentApplicationInput = {
  /** 权利要求书全文。与 `specification` 至少提供一项。 */
  claims?: string
  /** 说明书全文。与 `claims` 至少提供一项。 */
  specification?: string
  /** 摘要。 */
  abstract?: string
  /** 发明名称。 */
  title?: string
  /** 专利类型；缺省时按发明检查并给出 warning。 */
  patent_type?: PatentType
  /** 是否有附图；缺省时由说明书文本推断。 */
  has_drawings?: boolean
  /** 技术领域；`chemical`/`software` 启用领域规则。 */
  tech_domain?: TechDomain
  /** 声明的附图数量。 */
  drawing_count?: number
  /** 请求书中的摘要附图号。 */
  abstract_figure_number?: number
  /** 各幅附图的形式证据（生成/复核工具的输出）；提供时评审附图形式。 */
  figures?: ReviewFigureFormInput[]
  /** 权利要求项数上限；超出时报 `claim-count`。 */
  max_claims?: number
}

/** `figures` 参数的单幅证据（工具入参形状）。 */
export type ReviewFigureFormInput = {
  /** 图号（1 起）。 */
  figure_number: number
  /** 目标法域。 */
  office: TargetOffice
  /** 色彩策略；缺省 grayscale。 */
  style?: 'grayscale' | 'semantic'
  /** 落版页上是否已标注图号。 */
  has_caption: boolean
  /** 本幅是否为请求书指定的摘要附图。 */
  abstract_figure?: boolean
  /**
   * 实际 SVG artifact 路径（工作区相对或绝对）。
   * 给出时由本工具读取该文件，量测画布尺寸与图面文字字号后折算字高；不采用调用方填写的数值。
   */
  svg_path?: string
  /** `verify_patent_figure` 的 findings。 */
  render_findings?: { check: string; message: string }[]
  /** 交付复核的 findings。 */
  delivery_findings?: { check: string; message: string }[]
}

/** `review_patent_application` 的规范输出。 */
export type ReviewPatentApplicationOutput = ReviewReport

/** 工具名；报告范围说明与错误上下文共用。 */
const TOOL_NAME = 'review_patent_application'

/**
 * 渲染一条 finding 的模型可读行。
 * @param finding - 带编号的 finding。
 * @returns 问题行，以及可选的命中原文与修改建议行。
 */
function renderFinding(finding: ReviewReportFindingView): string[] {
  const where = finding.locator.kind === 'claim'
    ? `权利要求 ${String(finding.locator.claim ?? 0)}`
    : finding.locator.kind === 'figure'
      ? `附图 ${String(finding.locator.figure ?? 0)}`
      : finding.locator.kind === 'section' ? `说明书·${finding.locator.section ?? ''}` : '全篇'
  const basis = finding.basis === undefined ? '' : `（依据：${finding.basis}）`
  const lines = [`- [${finding.id}] ${where}｜${finding.rule}：${finding.message}${basis}`]
  if (finding.evidence !== undefined) lines.push(`  命中：${finding.evidence}`)
  if (finding.suggestion !== undefined) lines.push(`  → 建议：${finding.suggestion}`)
  return lines
}

/**
 * 把评审报告渲染为模型可读的 Markdown。
 * @param value - 评审报告。
 * @returns 结论行、分组 findings 与输入指纹。
 */
export function renderReviewReport(value: ReviewReportView): string {
  const scope = [
    value.reviewed_scope.claims ? '权利要求' : '',
    value.reviewed_scope.specification ? '说明书' : '',
    value.reviewed_scope.figures ? '附图' : '',
  ].filter(part => part !== '').join('+')
  const header = `申请文件评审：${value.passed ? '通过（未发现 error）' : '未通过'}`
    + `（error ${String(value.counts.error)}、warning ${String(value.counts.warning)}；`
    + `未评估 ${String(value.counts.not_assessed)} 项；已评审 ${scope}）`
  const sections: Array<[string, ReviewReportFindingView[]]> = [
    ['## 必须修改（error）', value.findings.filter(finding => finding.severity === 'error')],
    ['## 需要复核（warning）', value.findings.filter(finding => finding.severity === 'warning')],
    ['## 未评估（信息）', value.findings.filter(finding => finding.severity === 'info')],
  ]
  const lines = [header]
  for (const [title, findings] of sections) {
    lines.push(title)
    if (findings.length === 0) {
      lines.push('- 无')
      continue
    }
    for (const finding of findings) lines.push(...renderFinding(finding))
  }
  const evaluated = renderEvaluatedTexts(value.evaluated)
  if (evaluated !== '') lines.push('', evaluated)
  return lines.join('\n')
}

/**
 * 把工具入参的附图证据归一为评审层类型。
 * @param figures - 模型给出的逐幅证据。
 * @param hasDrawings - 模型是否声明有附图。
 * @returns 归一后的证据；未提供时 undefined。
 * @throws PatentToolError 图号不是正整数，或证据与 `has_drawings=false` 矛盾时。
 */
async function normalizeFigureEvidence(
  figures: ReviewFigureFormInput[] | undefined,
  hasDrawings: boolean | undefined,
  cwd: string,
): Promise<FigureFormEvidence[] | undefined> {
  if (figures === undefined) return undefined
  if (figures.length > 0 && hasDrawings === false) {
    throw new PatentToolError(
      'invalid_tool_input',
      'figures 与 has_drawings 矛盾：给了附图形式证据却声明没有附图，请去掉 has_drawings=false 或修正证据',
      { tool: TOOL_NAME },
    )
  }
  return Promise.all(figures.map(async (figure): Promise<FigureFormEvidence> => {
    if (!Number.isInteger(figure.figure_number) || figure.figure_number < 1) {
      throw new PatentToolError(
        'invalid_tool_input',
        `figures[].figure_number 必须是正整数：${String(figure.figure_number)}`,
        { tool: TOOL_NAME },
      )
    }
    let metrics: Pick<FigureFormEvidence, 'charHeightMm' | 'placedWidthMm' | 'placedHeightMm'> = {}
    if (figure.svg_path !== undefined) {
      const { svg } = await readSvgInput(figure.svg_path, cwd, TOOL_NAME)
      let report: RenderCheckReport
      try {
        report = checkFigureRendering(svg, { textClearanceMm: 0 })
      } catch (error) {
        throw new PatentToolError('invalid_tool_input', `SVG 量测被拒：${errorMessage(error)}`, { tool: TOOL_NAME })
      }
      const placedWidthMm = report.widthMm
      const placedHeightMm = report.heightMm
      const fontBoxRatio = GLYPH_ASCENT_RATIO + GLYPH_DESCENT_RATIO
      const minBodyHeightMm = measureMinBodyFontHeightMm(svg)
      const charHeightMm = minBodyHeightMm === undefined
        ? undefined
        : charHeightFromFontSizeMm(minBodyHeightMm / fontBoxRatio)
      metrics = {
        ...(placedWidthMm === undefined ? {} : { placedWidthMm }),
        ...(placedHeightMm === undefined ? {} : { placedHeightMm }),
        ...(charHeightMm === undefined ? {} : { charHeightMm }),
      }
    }
    return {
      figureNumber: figure.figure_number,
      office: figure.office,
      style: figure.style ?? 'grayscale',
      hasCaption: figure.has_caption,
      ...(figure.abstract_figure === undefined ? {} : { abstractFigure: figure.abstract_figure }),
      ...metrics,
      ...(figure.render_findings === undefined ? {} : { renderFindings: figure.render_findings }),
      ...(figure.delivery_findings === undefined ? {} : { deliveryFindings: figure.delivery_findings }),
    }
  }))
}

/**
 * 量测源 SVG 图面正文文字的最小占位框高度（根坐标系，毫米）。
 * 图号、页码与视图名角色不参与正文最小字高。
 * @param svg - 完整 SVG 文本。
 * @returns 最小占位框高度；无可量测正文文字时 undefined。
 */
function measureMinBodyFontHeightMm(svg: string): number | undefined {
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })
  let minimum: number | undefined
  for (const text of scan.texts) {
    if (text.role !== undefined && NON_BODY_TEXT_ROLES.has(text.role)) continue
    const corners = quadCorners(textQuad(text))
    const up = corners[3]
    const origin = corners[0]
    const height = Math.hypot(up[0] - origin[0], up[1] - origin[1])
    minimum = minimum === undefined ? height : Math.min(minimum, height)
  }
  return minimum
}

/** `review_patent_application` 工具工厂依赖：路径基准解析。 */
export type ReviewPatentApplicationToolDeps = {
  /** 显式工作目录覆盖（库调用/测试）；缺省按调用解析。 */
  readonly cwd?: string
  /** 按调用解析会话工作目录。 */
  readonly resolveCwd?: ToolCwdResolver
}

/**
 * 构建 `review_patent_application` 工具。
 * @param deps - 路径基准解析依赖。
 * @returns 可注册的工具定义。
 */
export function createReviewPatentApplicationTool(deps: ReviewPatentApplicationToolDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL_NAME,
    description: [
      '按专利法/实施细则/审查指南的形式口径，对一份专利申请文件跑确定性评审（不调用模型）。',
      '- 权利要求：claim_lint 的编号、引用方向、多项从属、引用基础、主题名称、两部分式、功能性/工艺限定、结尾标点等；',
      '- 说明书与摘要：validate_specification 的五部分结构、标题集合、附图引用形式、名称/摘要长度、禁止性内容、模糊表述、实施例、数值范围与领域规则等；',
      '- 两者都给时同时跑权项—说明书特征覆盖（A26.4）。',
      '- 附图：给 `figures` 形式证据时，按目标法域核对色彩策略、图号、字高与摘要附图缩放，并把渲染/交付复核的发现并入同一报告；每项给 `svg_path` 时由本工具读取实际文件量测画布与文字字号，不采用调用方填写的尺寸或字高；声明有附图却未给证据时只声明附图形式未评审，不读成通过。',
      '至少提供 claims 或 specification 之一；只给一半时，报告用未评估项声明另一半未评审，不会把它读成通过。',
      '每条 finding 带报告内唯一的 F 编号、定位、命中原文与法条依据；passed 只表示已运行的确定性规则未发现 error，不表示符合专利法；未评估项单列。',
      '结果末尾给出实际读到的文本字数与指纹，便于另一次评审对照是否读的是同一份文本。',
    ].join(''),
    parameters: {
      claims: { type: 'string', description: '权利要求书全文（可选，但与 specification 至少提供一项）。' },
      specification: { type: 'string', description: '说明书全文（可选，但与 claims 至少提供一项）。' },
      abstract: { type: 'string', description: '摘要（可选）；提供时检查篇幅、关键词行、附图号与宣传语。' },
      title: { type: 'string', description: '发明名称（可选）；提供时检查长度与禁用词。' },
      patent_type: {
        type: 'string',
        enum: ['invention', 'utility_model'],
        description: '专利类型；缺省时按发明检查并给出 warning。',
      },
      has_drawings: { type: 'boolean', description: '是否有附图；缺省时由说明书文本推断。' },
      tech_domain: {
        type: 'string',
        enum: ['mechanical', 'electrical', 'chemical', 'software', 'general'],
        description: '技术领域；chemical/software 启用对应领域规则。',
      },
      drawing_count: { type: 'integer', description: '声明的附图数量（正整数，可选），与附图说明条目数比对。' },
      abstract_figure_number: { type: 'number', description: '请求书中的摘要附图号（可选）。' },
      figures: {
        ...FIGURE_FORM_EVIDENCE_SCHEMA,
        description: '各幅附图的形式证据（可选）：按图给出 svg_path（实际 SVG artifact，由本工具量测）、verify_patent_figure 的 findings 与交付复核结果；不给时附图形式不评审。',
      },
      max_claims: { type: 'number', description: '权利要求项数上限（可选）；超出时报 claim-count。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          passed: { type: 'boolean', required: true },
          counts: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              error: { type: 'number', required: true },
              warning: { type: 'number', required: true },
              not_assessed: { type: 'number', required: true },
            },
          },
          reviewed_scope: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              claims: { type: 'boolean', required: true },
              specification: { type: 'boolean', required: true },
              figures: { type: 'boolean', required: true },
            },
          },
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                source: {
                  type: 'string',
                  required: true,
                  enum: ['claim_lint', 'claim_check', 'spec_check', 'figure_check', 'review'],
                },
                rule: { type: 'string', required: true },
                severity: { type: 'string', required: true, enum: ['error', 'warning', 'info'] },
                not_assessed: { type: 'boolean' },
                message: { type: 'string', required: true },
                suggestion: { type: 'string' },
                locator: {
                  type: 'object',
                  additionalProperties: false,
                  required: true,
                  properties: {
                    kind: { type: 'string', required: true, enum: ['claim', 'figure', 'section', 'document'] },
                    claim: { type: 'number' },
                    figure: { type: 'number' },
                    section: { type: 'string' },
                  },
                },
                evidence: { type: 'string' },
                basis: { type: 'string' },
                line: { type: 'number' },
              },
            },
          },
          evaluated: { type: 'array', required: true, items: EVALUATED_TEXT_SCHEMA },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderReviewReport(value) }],
    },
    execute: async (args, exec) => {
      const cwd = await callCwd(deps, exec)
      const claims = args.claims
      const specification = args.specification
      const hasClaims = claims !== undefined && claims.trim().length > 0
      const hasSpecification = specification !== undefined && specification.trim().length > 0
      if (!hasClaims && !hasSpecification) {
        throw new PatentToolError(
          'invalid_tool_input',
          '至少提供 claims 或 specification；两者都为空时无法评审',
          { tool: TOOL_NAME },
        )
      }
      if (args.drawing_count !== undefined && (!Number.isInteger(args.drawing_count) || args.drawing_count < 1)) {
        throw new PatentToolError(
          'invalid_tool_input',
          `drawing_count 必须是正整数：${String(args.drawing_count)}`,
          { tool: TOOL_NAME },
        )
      }
      const figures = await normalizeFigureEvidence(args.figures, args.has_drawings, cwd)
      const aggregated = aggregateReviewFindings({
        ...(claims === undefined ? {} : { claims }),
        ...(specification === undefined ? {} : { specification }),
        ...(args.abstract === undefined ? {} : { abstract: args.abstract }),
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.patent_type === undefined ? {} : { patentType: args.patent_type }),
        ...(args.has_drawings === undefined ? {} : { hasDrawings: args.has_drawings }),
        ...(args.tech_domain === undefined ? {} : { techDomain: args.tech_domain }),
        ...(args.drawing_count === undefined ? {} : { drawingCount: args.drawing_count }),
        ...(args.abstract_figure_number === undefined
          ? {}
          : { abstractFigureNumber: args.abstract_figure_number }),
        ...(figures === undefined ? {} : { figures }),
        ...(args.max_claims === undefined ? {} : { maxClaims: args.max_claims }),
      })
      return buildReviewReport(aggregated.findings, aggregated.reviewed_scope, aggregated.evaluated)
    },
  })
}
