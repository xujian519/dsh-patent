/**
 * `assemble_patent_figures` tool: 把按图号排好序的图形拼成可直接提交的附图附件，
 * 并按需另出 40×60 毫米的摘要附图。
 *
 * 独立附图附件与成文文档是两条交付路径：成文文档的页码由文书页脚承载，本工具
 * 产出的每一页同样不画页码、不写 `data-dsh-role="sheet-number"`。分页与页码留在
 * 提交系统（2026-11-30 裁决）。
 *
 * 输入应是未落版的图形 SVG（`generate_patent_figure` 的 `target_office: "none"`、
 * 直绘图型或 `generate_structure_figure` 的视图片段）。已落版的 A4 页也能拼，
 * 但会作为整页缩略图放入，图内自带的图号与页边距会一起缩小。
 * @module @deepseek-ai/dsh-patent-tools/tool/assemble-patent-figures
 */

import { mkdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { lookupCaseRoot } from '@deepseek-ai/dsh-patent-core-host'
import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'
import { evaluateFigureEvidence } from '@deepseek-ai/dsh-patent-filing'
import type { ParameterSchemaSpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import type { FigureLayoutSummary } from '../figure/figure-layout.ts'
import type { ExportFigurePort } from '../figure/inkscape-renderer.ts'
import { figureCaption, officeProfile, TARGET_OFFICES } from '../figure/office-profile.ts'
import type { OfficeProfile, TargetOffice } from '../figure/office-profile.ts'
import { captionMetadataValues, findCaptionMetadata } from '../figure/svg-caption-metadata.ts'
import { captionFigureNumber, parseDrawingSvg, submissionRotationWarnings, visibleCaptionRange } from '../figure/submission-page.ts'
import { buildAbstractFigure, buildFigureSheet } from '../figure/submission-sheet.ts'
import type { SheetFigureInput } from '../figure/submission-sheet.ts'
import { readRotation } from './figure-submission.ts'
import { FIGURE_LAYOUT_SUMMARY_SCHEMA } from './figure-tool-schemas.ts'
import { readSvgInput } from './internal/svg-input.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

/** 依赖注入：部署默认法域/输出目录、导出端口与摘要附图的字高下限。 */
export type AssemblePatentFiguresDeps = {
  /** 工作目录基准，默认 `process.cwd()`。 */
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /** 未传 `target_office` 时的部署默认法域，默认 `cnipa`。 */
  defaultOffice?: TargetOffice
  /** 未传 `output_dir` 时的部署默认输出目录；仍缺省时写到工作目录。 */
  defaultOutputDir?: string
  /** Inkscape 导出端口；缺省时 `export_pdf: true` 报 setup_required。 */
  exportFigure?: ExportFigurePort | undefined
  /** 摘要附图的字高内控下限（毫米，Config.figureMinCharHeightMm）；缺省只量测。 */
  minCharHeightMm?: number
  /** 所级体例的纸面净距下限（`leader.paperGapMinMm`）；缺省不做纸面净距判定。 */
  resolvePaperGapMinMm?: (office: TargetOffice) => Promise<number | undefined>
  /** 拼版证据门禁；`require`（默认）拒绝无验收或未通过的图，`warn` 只记提示并标记降级。 */
  figureAssembleGate?: 'require' | 'warn'
  /** 按需读取附图复核能力；缺省表示部署未发布 `patentFigureCapabilities`。 */
  figureCapabilities?: () => FigureCapabilityProviders | undefined
  /** `workbenchCaseRoot`；与 `case_id` 一起解析案卷目录。 */
  workRoot?: string
}

/** 一幅待拼版的图：源图路径与落版图号。 */
export type AssembleFigureInput = {
  /** 图形 SVG 路径（工作区相对或绝对）。 */
  path: string
  /** 落版图号（1 起）；必须等于数组下标 + 1。 */
  figure_number: number
}

/** 工具输入。 */
export type AssemblePatentFiguresInput = {
  /** 案件级验收引用；`require` 下必填。 */
  acceptance_ref?: string
  /** 按落版顺序排列的图；数组顺序即图号顺序。 */
  figures: AssembleFigureInput[]
  /** 案号；与部署工作根一起解析案卷目录。 */
  case_id?: string
  /** 输出目录（工作区相对或绝对）；缺省取部署默认，再缺省为工作目录。 */
  output_dir?: string
  /** 目标法域，默认取部署配置（再缺省 cnipa）。 */
  target_office?: TargetOffice
  /** 每页拼几幅，默认 1；2 时纵向拼两幅。 */
  figures_per_sheet?: number
  /** 摘要附图用的图号（1 起的图序）；缺省不生成摘要附图。 */
  abstract_figure?: number
  /** 图号字高（毫米），默认 4。 */
  caption_font_mm?: number
  /** 图号与图形之间的间距（毫米），默认 3。 */
  caption_gap_mm?: number
  /** 图面正文字号（用户单位：DOT 为 pt、直绘为毫米），只用于核算落版字高。 */
  body_font_size?: number
  /** 每幅图形绕各自版心中心顺时针旋转的角度（默认 0）；与单幅落版共用旋转口径。 */
  rotate_deg?: number
  /** 为 true 时把每页再导出同名 PDF；需要 Inkscape 与 subprocess 服务。 */
  export_pdf?: boolean
}

/** 一页拼版结果。 */
export type AssemblePatentFiguresPage = {
  /** SVG 页路径（工作区相对或绝对）。 */
  path: string
  /** SVG 页绝对路径。 */
  absolutePath: string
  /** 本页包含的图号（1 起）。 */
  figureNumbers: number[]
  /** 本页写上的图号文字（已自带图号的输入不重复标注）。 */
  captions: string[]
  /** 本页实际可见的图号整数（含源图自带与本次写入）。 */
  visibleFigureNumbers: number[]
  /** 本页各幅的落版记录（策略为 `packed-sheet`）。 */
  layouts: FigureLayoutSummary[]
  /** 导出的 PDF 路径；未导出时缺省。 */
  pdfPath?: string
  /** 导出的 PDF 绝对路径；未导出时缺省。 */
  pdfAbsolutePath?: string
}

/** 摘要附图结果。 */
export type AssemblePatentFiguresAbstract = {
  /** 摘要附图 SVG 路径。 */
  path: string
  /** 摘要附图 SVG 绝对路径。 */
  absolutePath: string
  /** 缩略后的缩放比。 */
  pageScale: number
  /** 摘要视图的落版记录；与同图主图页的原图引用相同、布局摘要不同。 */
  layout: FigureLayoutSummary
  /** 缩略后正文数字/字母的字高（毫米）；未提供 body_font_size 时缺省。 */
  charHeightMm?: number
}

/** 工具输出。 */
export type AssemblePatentFiguresOutput = {
  /** 按顺序排列的拼版页。 */
  pages: AssemblePatentFiguresPage[]
  /** 摘要附图；未请求时缺省。 */
  abstractFigure?: AssemblePatentFiguresAbstract
  /** 提示（输入已带图号、缩放截断、摘要附图字高不足等）。 */
  warnings: string[]
  /** 是否在降级门禁下产出（`figureAssembleGate: warn` 或证据不通过）。 */
  degraded: boolean
}

/** 已读入的一幅源图。 */
type SourceFigure = {
  absolutePath: string
  path: string
  svg: string
  caption?: string
}

/** 图号证据或可见图号文本：输入已自带图号时拼版不再重复标注。 */
const CAPTION_TEXT = /<text\b[^>]*\bdata-dsh-role\s*=\s*["']caption["'][^>]*>/i

const DESCRIPTION = [
  '把按图号顺序给出的图形 SVG 拼成可直接提交的附图附件：默认一页一幅，`figures_per_sheet: 2` 时纵向拼两幅；每幅图号按其目标法域写法（图1 / Fig. 1 / FIG. 1）落在图形正下方，中国单幅也编号，PCT/USPTO 单幅不编号。',
  '',
  '页码不入图：拼版页不写页码、不写 `data-dsh-role="sheet-number"`，分页与连续页码由成文文档页脚或提交系统承载。产物文件名带页序（`figure-sheet-1.svg`…），这是排版顺序，不是图内页码。',
  '',
  '输入应是未落版的图形 SVG（`generate_patent_figure` 传 `target_office: "none"`、直绘图型，或 `generate_structure_figure` 的视图片段）。源图自带可见图号时必须恰好一个且与该图序的目标写法一致（图1位置出现图99、重复图号或图1A/1B 均拒绝）；仅 metadata 不算可见图号，会剥离后按目标写法补标。已落版的主体页（A4 幅面或拼版页）与 40×60 毫米摘要视图会被拒绝：整页再次拼版会双重缩放、出现重复图号并裁边；请传图形本体。每页返回实际可见图号范围 `visibleFigureNumbers` 与逐幅落版记录 `layouts`（角色、策略、旋转、图号角色、留白、尺寸、原图引用与布局摘要）。',
  '',
  '同一页只拼方向一致的图形：竖向与横向混拼会拒绝，调用方应按方向分页或先统一旋转角。`rotate_deg`（0/90/180/270，默认 0）把每幅图形绕各自版心中心顺时针旋转，与单幅落版共用旋转口径；中国法域顺时针 90° 图顶朝右、180° 倒置，横放需要图顶朝左时用 270°。单幅按可绘图区等比缩放，放大上限 4 倍、缩小到 25% 以下给出提示；横长图与超高图按旋转后的占位等比适配，不会裁边。',
  '',
  '`abstract_figure` 给出图序时另写 `abstract-figure.svg`：把该图等比缩进 40×60 毫米版心（《专利审查指南》第二部分第二章 2.4），不画图号与页码；给 `body_font_size` 时按图内最小实测字号核算缩略后的字高，低于部署的 `figureMinCharHeightMm` 时提示。',
  '',
  '`acceptance_ref` 指向案件级验收文件；默认 `figureAssembleGate: require` 只拼复核通过的图，逐图核对记录、图号、artifact 与源图字节。缺验收或任一图未通过时拒绝并给出补验收路径（`verify_patent_figure` → `record_figure_review`），不提供 force/skip 旁路。',
  '',
  '`export_pdf: true` 时用本机 Inkscape 把每页再导出同名 PDF（一页一个文件，按文件名顺序即提交顺序）；未安装 Inkscape 或宿主未挂载 subprocess 时报 setup_required，不产出半成品。',
].join('\n')

const PARAMETERS = {
  acceptance_ref: {
    type: 'string',
    description: '案件级验收引用 `figure_acceptance@…`；`figureAssembleGate: require`（默认）下必填，覆盖本次全部附图',
  },
  figures: {
    type: 'array',
    required: true,
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', required: true, description: '图形 SVG 路径（工作区相对或绝对）；应尚未落版' },
        figure_number: { type: 'integer', required: true, description: '落版图号（1 起）；必须等于数组下标 + 1' },
      },
    },
    description: '按落版顺序排列的图；数组顺序即图号顺序，图号必须从 1 连续',
  },
  case_id: {
    type: 'string',
    description: '案号；与部署工作根一起解析案卷目录（验收记录所在处）',
  },
  output_dir: {
    type: 'string',
    description: '输出目录（工作区相对或绝对）；缺省取部署默认 figureOutputDir，再缺省为工作目录',
  },
  target_office: {
    type: 'string',
    enum: [...TARGET_OFFICES],
    description: '目标法域（默认取部署 figureTargetOffice，再缺省 cnipa）：决定幅面、页边距与图号写法',
  },
  figures_per_sheet: {
    type: 'integer',
    enum: [1, 2],
    description: '每页拼几幅，默认 1；2 时纵向拼两幅（方向必须一致）',
  },
  abstract_figure: {
    type: 'integer',
    description: '摘要附图用的图号（1 起的图序）：给出时另写 40×60 毫米的 abstract-figure.svg',
  },
  caption_font_mm: {
    type: 'number',
    description: '图号字高（毫米，默认 4），须为正数',
  },
  caption_gap_mm: {
    type: 'number',
    description: '图号与图形之间的间距（毫米，默认 3），须为正数',
  },
  body_font_size: {
    type: 'number',
    description: '图面正文字号（用户单位：DOT 为 pt、直绘为毫米），只用于核算落版字高与摘要附图可辨量',
  },
  rotate_deg: {
    type: 'integer',
    enum: [0, 90, 180, 270],
    description: '每幅图形绕各自版心中心顺时针旋转的角度（默认 0）：横长图配竖向版心时用 270（图顶朝左），落版宽高随之互换；图号仍落在图形正下方',
  },
  export_pdf: {
    type: 'boolean',
    description: '默认 false：为 true 时用本机 Inkscape 把每页导出同名 PDF；需要 Inkscape 与 subprocess',
  },
} satisfies ParameterSchemaSpec

/** 拼接产物与摘要附图共用的路径字段（相对路径与绝对路径成对出现）。 */
const FILE_PATH_PROPERTIES = {
  path: { type: 'string', required: true },
  absolutePath: { type: 'string', required: true },
} as const

/**
 * Build the `assemble_patent_figures` tool.
 * @param deps - deployment defaults and the optional Inkscape export port.
 * @returns a registry-ready tool definition.
 */
export function createAssemblePatentFiguresTool(deps: AssemblePatentFiguresDeps = {}): ToolDefinition {
  return defineTool({
    name: 'assemble_patent_figures',
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pages: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ...FILE_PATH_PROPERTIES,
                figureNumbers: {
                  type: 'array',
                  required: true,
                  items: { type: 'integer' },
                },
                captions: {
                  type: 'array',
                  required: true,
                  items: { type: 'string' },
                },
                visibleFigureNumbers: {
                  type: 'array',
                  required: true,
                  items: { type: 'integer' },
                },
                layouts: {
                  type: 'array',
                  required: true,
                  items: FIGURE_LAYOUT_SUMMARY_SCHEMA,
                },
                pdfPath: { type: 'string' },
                pdfAbsolutePath: { type: 'string' },
              },
            },
          },
          abstractFigure: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ...FILE_PATH_PROPERTIES,
              pageScale: { type: 'number', required: true },
              layout: { ...FIGURE_LAYOUT_SUMMARY_SCHEMA, required: true },
              charHeightMm: { type: 'number' },
            },
          },
          warnings: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
          degraded: {
            type: 'boolean',
            required: true,
            description: 'true 表示在降级门禁下产出：结果不得作为正式可提交交付',
          },
        },
      },
      render: (_args, value) => {
        const lines = [`附图集：${String(value.pages.length)} 页`]
        for (const page of value.pages) {
          lines.push(`- ${page.path}：图 ${page.figureNumbers.join('、')}${page.pdfPath === undefined ? '' : `；PDF ${page.pdfPath}`}`)
        }
        if (value.abstractFigure !== undefined) {
          lines.push(
            `摘要附图：${value.abstractFigure.path}（缩放 ${value.abstractFigure.pageScale.toFixed(2)} 倍${value.abstractFigure.charHeightMm === undefined ? '' : `，字高约 ${String(Math.round(value.abstractFigure.charHeightMm * 100) / 100)} 毫米`}）`,
          )
        }
        lines.push('', '图内不画页码：分页与页码由成文文档页脚或提交系统承载。')
        if (value.degraded) lines.push('', '降级产出：本次未通过附图证据门禁，不得作为正式可提交交付。')
        if (value.warnings.length > 0) lines.push('', '## 提示', ...value.warnings.map(warning => `- ${warning}`))
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute: async (args, exec) => {
      const cwd = await callCwd(deps, exec)
      return runAssemble(args, exec, { ...deps, cwd })
    },
  })
}

/**
 * 校验图号连续性。
 * @param figures - 工具输入的图列表。
 * @throws PatentToolError('invalid_tool_input') 图列为空或图号不等于下标 + 1 时。
 */
function assertFigureNumbers(figures: readonly AssembleFigureInput[]): void {
  if (figures.length === 0) {
    throw new PatentToolError('invalid_tool_input', 'figures 不能为空：请按落版顺序给出至少一幅 SVG', { tool: 'assemble_patent_figures' })
  }
  for (const [index, figure] of figures.entries()) {
    if (figure.figure_number !== index + 1) {
      throw new PatentToolError(
        'invalid_tool_input',
        `figures[${String(index)}].figure_number 必须是 ${String(index + 1)}：数组顺序即落版顺序，图号必须从 1 连续`,
        { tool: 'assemble_patent_figures' },
      )
    }
  }
}

/**
 * 按拼版门禁复核全部附图证据。
 * @param args - 工具输入（验收引用、图列表与案号）。
 * @param deps - 部署默认值、能力提供方与工作根。
 * @param cwd - 工作目录。
 * @param exec - 执行上下文（取消信号）。
 * @param warnings - 收集降级提示的数组。
 * @returns 是否为降级产出。
 * @throws PatentToolError `require` 下缺少验收引用、无法解析案卷目录、能力未接线或任一图未通过时。
 */
async function checkAssembleEvidence(
  args: AssemblePatentFiguresInput,
  deps: AssemblePatentFiguresDeps,
  cwd: string,
  exec: { signal: AbortSignal },
  warnings: string[],
): Promise<boolean> {
  const gate = deps.figureAssembleGate ?? 'require'
  const acceptanceRef = args.acceptance_ref
  if (acceptanceRef === undefined) {
    const message = '拼版需要案件级 acceptance_ref：请先 verify_patent_figure 写验收、record_figure_review 签发审批，再按同一验收引用拼版'
    if (gate === 'require') throw new PatentToolError('figure_evidence_rejected', message, { tool: 'assemble_patent_figures' })
    warnings.push(`${message}（figureAssembleGate=warn，本次为降级产出）`)
    return true
  }
  const found = lookupCaseRoot({
    caseId: args.case_id,
    workRoot: deps.workRoot,
    cwd,
    createNameError: message => new PatentToolError('invalid_tool_input', message, { tool: 'assemble_patent_figures' }),
  })
  const caseDir = found.kind === 'unresolved' ? undefined : found.dir
  if (caseDir === undefined) {
    const message = '给出 acceptance_ref 时必须能解析案卷目录：请传 case_id 并配置工作根，或在案卷目录内调用'
    if (gate === 'require') throw new PatentToolError('invalid_tool_input', message, { tool: 'assemble_patent_figures' })
    warnings.push(`${message}（本次为降级产出）`)
    return true
  }
  const providers = deps.figureCapabilities?.()
  if (providers === undefined) {
    const message = '部署未发布 patentFigureCapabilities，验收无法重算'
    if (gate === 'require') throw new PatentToolError('setup_required', message, { tool: 'assemble_patent_figures' })
    warnings.push(`${message}（本次为降级产出）`)
    return true
  }
  const sourcePaths = args.figures.map(figure => resolve(cwd, figure.path))
  for (const [index] of args.figures.entries()) {
    try {
      await evaluateFigureEvidence({
        caseDir,
        acceptanceRef,
        figureNumber: index + 1,
        sourcePaths,
        gate: 'error',
        providers,
        signal: exec.signal,
      })
    } catch (error) {
      const message = `图 ${String(index + 1)} 验收未通过：${errorMessage(error)}。补验收：verify_patent_figure 写 acceptance_out → record_figure_review 签发 → 重新拼版`
      if (gate === 'require') {
        // 单图评估把缺提供方之外的失败都归到证据拒绝；提供方缺失已在本函数前面单独报 setup_required。
        throw new PatentToolError('figure_evidence_rejected', message, { tool: 'assemble_patent_figures' })
      }
      warnings.push(`${message}（figureAssembleGate=warn，本次为降级产出）`)
      return true
    }
  }
  return false
}

/**
 * 执行一次附图集拼版。
 * @param args - 工具输入。
 * @param exec - 执行上下文（取消信号）。
 * @param deps - 部署默认值与导出端口。
 * @returns 拼版页、摘要附图与提示。
 * @throws PatentToolError 输入、图形或导出不可用时。
 */
async function runAssemble(
  args: AssemblePatentFiguresInput,
  exec: { signal: AbortSignal },
  deps: AssemblePatentFiguresDeps & { readonly cwd: string },
): Promise<AssemblePatentFiguresOutput> {
  const cwd = deps.cwd
  assertFigureNumbers(args.figures)
  const warnings: string[] = []
  const degraded = await checkAssembleEvidence(args, deps, cwd, exec, warnings)
  const office = args.target_office ?? deps.defaultOffice ?? 'cnipa'
  const profile = officeProfile(office)
  const rotateDeg = readRotation(args.rotate_deg, 'assemble_patent_figures')
  const paperGapMinMm = deps.resolvePaperGapMinMm === undefined ? undefined : await deps.resolvePaperGapMinMm(office)
  const perSheet = args.figures_per_sheet ?? 1
  const abstractIndex = readAbstractIndex(args.abstract_figure, args.figures.length)
  if (args.export_pdf === true && deps.exportFigure === undefined) {
    throw new PatentToolError(
      'setup_required',
      '导出 PDF 需要本机 Inkscape 与宿主 subprocess 服务：请安装 Inkscape（Config.inkscapeExecutable 或 PATH），或省略 export_pdf 只交付 SVG',
      { tool: 'assemble_patent_figures' },
    )
  }
  const outputDir = resolve(cwd, args.output_dir ?? deps.defaultOutputDir ?? '.')
  await mkdir(outputDir, { recursive: true })

  const sources: SourceFigure[] = []
  for (const [index, figure] of args.figures.entries()) {
    const source = await readSvgInput(figure.path, cwd, 'assemble_patent_figures')
    assertSheetSource(source.svg, figure.path)
    const expectedNumber = index + 1
    const expectedCaption = figureCaption(profile, expectedNumber, args.figures.length)
    const ownVisible = visibleCaptionRange(source.svg, profile)
    const ownCaptions = ownVisible.captions.length > 0 ? ownVisible.captions : captionMetadataValues(source.svg)
    if (ownCaptions.length > 0) {
      const matches = expectedCaption !== undefined
        && ownCaptions.length === 1
        && ownCaptions[0] === expectedCaption
        && ownCaptions.every(caption => captionFigureNumber(profile, caption) === expectedNumber)
      if (!matches) {
        const found = ownCaptions.join('、')
        const expected = expectedCaption ?? '本幅不标图号'
        throw new PatentToolError(
          'invalid_tool_input',
          `第 ${String(expectedNumber)} 幅源图自带可见图号「${found}」，与期望图号「${expected}」不一致或无法唯一识别；请在源图中改正或移除图号后重排（禁止图1A/1B 静默改号与重复图号）`,
          { tool: 'assemble_patent_figures' },
        )
      }
      sources.push({ ...source })
    } else {
      sources.push({ ...source, ...captionFor(profile, expectedNumber, args.figures.length) })
    }
  }

  const pageCount = Math.ceil(sources.length / perSheet)
  const pages: AssemblePatentFiguresPage[] = []
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    const chunk = sources.slice(pageIndex * perSheet, (pageIndex + 1) * perSheet)
    const sheet = buildSheetPage({
      profile,
      chunk,
      captionFontMm: args.caption_font_mm,
      captionGapMm: args.caption_gap_mm,
      bodyFontSize: args.body_font_size,
      rotateDeg,
      paperGapMinMm,
    })
    warnings.push(...sheet.warnings.map(warning => `第${String(pageIndex + 1)}页：${warning}`))
    const pagePath = resolve(outputDir, `figure-sheet-${String(pageIndex + 1)}.svg`)
    await writeFileAtomic(pagePath, sheet.svg, { mode: 0o644 })
    const page: AssemblePatentFiguresPage = {
      path: relative(cwd, pagePath),
      absolutePath: pagePath,
      figureNumbers: chunk.map((_source, offset) => pageIndex * perSheet + offset + 1),
      captions: sheet.captions,
      visibleFigureNumbers: [...sheet.visibleFigureNumbers],
      layouts: [...sheet.layouts],
    }
    if (args.export_pdf === true) {
      const pdfPath = resolve(outputDir, `figure-sheet-${String(pageIndex + 1)}.pdf`)
      const exported = await deps.exportFigure?.({
        path: pagePath,
        outcomePath: pdfPath,
        format: 'pdf',
        signal: exec.signal,
      })
      /* v8 ignore next -- export_pdf requires the port above; this arm guards composition drift */
      if (exported === undefined) throw new PatentToolError('setup_required', '导出端口未接线', { tool: 'assemble_patent_figures' })
      if (!exported.ok) {
        throw new PatentToolError(
          exported.code === 'not_installed' ? 'setup_required' : 'tool_execution_failed',
          `导出第 ${String(pageIndex + 1)} 页 PDF 失败：${exported.error}`,
          { tool: 'assemble_patent_figures' },
        )
      }
      page.pdfPath = relative(cwd, pdfPath)
      page.pdfAbsolutePath = pdfPath
    }
    pages.push(page)
  }

  const result: AssemblePatentFiguresOutput = { pages, warnings, degraded }
  if (abstractIndex !== undefined) {
    const source = sources[abstractIndex - 1]
    /* v8 ignore next -- readAbstractIndex bounds the value against figures */
    if (source === undefined) throw new PatentToolError('invalid_tool_input', `摘要附图号 ${String(abstractIndex)} 超出图号范围`, { tool: 'assemble_patent_figures' })
    if (hasOwnCaption(source.svg)) {
      warnings.push(`摘要附图源（图 ${String(abstractIndex)}）已带图号或已落版：40×60 毫米版心内会连同原有图号/页边距一起缩小，请改传未落版的图形`)
    }
    const abstract = buildAbstractFigure({
      drawingSvg: source.svg,
      ...(args.body_font_size === undefined ? {} : { bodyFontSize: args.body_font_size }),
      rotateDeg,
      ...(deps.minCharHeightMm === undefined ? {} : { minCharHeightMm: deps.minCharHeightMm }),
      ...(paperGapMinMm === undefined ? {} : { paperGapMinMm }),
    })
    warnings.push(...submissionRotationWarnings(profile, rotateDeg).map(warning => `摘要附图：${warning}`))
    warnings.push(...abstract.warnings.map(warning => `摘要附图：${warning}`))
    const abstractPath = resolve(outputDir, 'abstract-figure.svg')
    await writeFileAtomic(abstractPath, abstract.svg, { mode: 0o644 })
    result.abstractFigure = {
      path: relative(cwd, abstractPath),
      absolutePath: abstractPath,
      pageScale: abstract.pageScale,
      layout: abstract.layout,
      ...(abstract.charHeightMm === undefined ? {} : { charHeightMm: abstract.charHeightMm }),
    }
  }
  return result
}

/**
 * 摘要附图图号的边界校验。
 * @param value - 调用方给出的图序；undefined 表示不生成摘要附图。
 * @param figureCount - 本案图数。
 * @returns 校验后的图序；未请求时 undefined。
 * @throws PatentToolError('invalid_tool_input') 图序不是 1–图数 的整数时。
 */
function readAbstractIndex(value: number | undefined, figureCount: number): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || value < 1 || value > figureCount) {
    throw new PatentToolError(
      'invalid_tool_input',
      `abstract_figure 必须是 1–${String(figureCount)} 的图序：收到 ${String(value)}`,
      { tool: 'assemble_patent_figures' },
    )
  }
  return value
}

/** 输入是否已自带可见图号或图号 metadata。 */
function hasOwnCaption(svg: string): boolean {
  return findCaptionMetadata(svg) !== undefined || CAPTION_TEXT.test(svg) || visibleCaptionRange(svg).captions.length > 0
}

/**
 * 按目标法域取本幅图号。
 * @param profile - 目标法域规格。
 * @param figureNumber - 本幅图号（1 起）。
 * @param figureCount - 本案图数。
 * @returns 带图号的对象；该法域要求单幅不编号时为空对象。
 */
function captionFor(
  profile: OfficeProfile,
  figureNumber: number,
  figureCount: number,
): { caption?: string } {
  const caption = figureCaption(profile, figureNumber, figureCount)
  return caption === undefined ? {} : { caption }
}

/**
 * 读入时先校验 SVG 可解析，错误里点名具体文件。
 * @param svg - 文件文本。
 * @param path - 调用方给出的路径（报错定位）。
 * @throws PatentToolError('invalid_tool_input') 不是可落版的 SVG 时。
 */
function assertSheetSource(svg: string, path: string): void {
  try {
    parseDrawingSvg(svg, '拼版：')
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', `附图不是可落版的 SVG：${path}（${errorMessage(error)}）`, { tool: 'assemble_patent_figures' })
  }
}

/**
 * 拼一页并把结果收敛成工具层需要的形态。
 * @param args - 目标法域、本页源图与图号/字高/旋转参数。
 * @returns 拼版 SVG、本页图号、落版记录与提示。
 * @throws PatentToolError('invalid_tool_input') 图形尺寸或方向不允许拼版时。
 */
function buildSheetPage(args: {
  profile: OfficeProfile
  chunk: readonly SourceFigure[]
  captionFontMm: number | undefined
  captionGapMm: number | undefined
  bodyFontSize: number | undefined
  rotateDeg: 0 | 90 | 180 | 270
  paperGapMinMm: number | undefined
}): { svg: string; captions: string[]; visibleFigureNumbers: number[]; layouts: FigureLayoutSummary[]; warnings: string[] } {
  const figures: SheetFigureInput[] = args.chunk.map(source => ({
    drawingSvg: source.svg,
    ...(source.caption === undefined ? {} : { caption: source.caption }),
    ...(args.bodyFontSize === undefined ? {} : { bodyFontSize: args.bodyFontSize }),
    rotateDeg: args.rotateDeg,
  }))
  let sheet
  try {
    sheet = buildFigureSheet({
      profile: args.profile,
      figures,
      ...(args.captionFontMm === undefined ? {} : { captionFontMm: args.captionFontMm }),
      ...(args.captionGapMm === undefined ? {} : { captionGapMm: args.captionGapMm }),
      ...(args.paperGapMinMm === undefined ? {} : { paperGapMinMm: args.paperGapMinMm }),
    })
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', errorMessage(error), { tool: 'assemble_patent_figures' })
  }
  return {
    svg: sheet.svg,
    captions: args.chunk.flatMap(source => (source.caption === undefined ? [] : [source.caption])),
    visibleFigureNumbers: [...sheet.visibleFigureNumbers],
    layouts: [...sheet.layouts],
    warnings: sheet.warnings,
  }
}
