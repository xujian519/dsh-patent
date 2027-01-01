/**
 * `draft_patent_figure` tool：轻量附图草稿的渲染入口。
 *
 * 一次调用完成草稿的一次迭代：按规范图型 id 与输入形状查草稿渲染器并渲染——矢量渲染器
 * 出未落版图形 SVG，再经现有落版布局落成附图页；Open CAD Studio 渲染器经宿主
 * subprocess 调 `--serve` 在 `DSH-` 角色图层上绘制、存中间 DXF 并直接出 A4 附图页。
 * 随后跑渲染复核（`checkFigureRendering`）与形式合规核算（`drawingComplianceChecks`），
 * 把各项发现映射为草稿发现，经既有 Inkscape 导出端口出 PNG 预览，最后以修订号守卫写入
 * 案卷草稿存储。草稿路线不写 PDIR 文档、验收记录或 receipt，也不需要任何审批。首次调用
 * （没有草稿时省略 `expected_revision`）建立修订号 1；修改必须带上读到的当前修订号，
 * 过期基线按 `file_stale_version` 拒绝。
 * @module @deepseek-ai/dsh-patent-tools/tool/draft-patent-figure
 */

import { mkdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isRecord } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { drawingComplianceChecks, measureMinStrokeWidthMm } from '../figure/compliance.ts'
import { createFigureDraft, reviseFigureDraft } from '../figure/draft.ts'
import type {
  FigureDraft,
  FigureDraftFinding,
  FigureDraftInput,
  FigureDraftRender,
  FigureDraftRenderContext,
  FigureDraftRenderOptions,
} from '../figure/draft.ts'
import { figureDraftPath, publishFigureDraft } from '../figure/draft-store.ts'
import type { ResolvedStyle } from '../figure/drawing-style.ts'
import { resolveFigureCaption } from '../figure/figure-caption.ts'
import type { ExportFigurePort } from '../figure/inkscape-renderer.ts'
import { officeProfile } from '../figure/office-profile.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import { resolveDrawingType } from '../figure/registry.ts'
import { checkFigureRendering, clearanceMmForFigure } from '../figure/render-check.ts'
import { buildSubmissionPage, DEFAULT_CAPTION_FONT_MM } from '../figure/submission-page.ts'
import type { SubmissionPageMetrics } from '../figure/submission-page.ts'
import { SvgAnnotateError } from '../figure/svg-annotate.ts'
import {
  DraftRenderError,
  draftFindingsFromCompliance,
  draftFindingsFromRenderCheck,
  draftRendererTypeIds,
  draftVectorLegacyType,
  findDraftRenderer,
} from './draft-render.ts'
import type { DraftOcsPort } from './draft-render.ts'
import { callCwd } from './internal/cwd.ts'
import type { ToolCwdResolver } from './internal/cwd.ts'
import { mapFigureDraftError, readFigureDraftForTool, requireFigureNumber, resolveFigureDraftCaseDir } from './internal/draft-tool.ts'

const TOOL = 'draft_patent_figure'

/** 预览 PNG 的栅格分辨率（dpi）。 */
const PREVIEW_DPI = 200

/** 缺少 Inkscape 或导出端口时的安装指引。 */
const PREVIEW_SETUP_MESSAGE = '草稿预览 PNG 需要本机 Inkscape（宿主未挂载 subprocess 或未找到 Inkscape 可执行文件）：'
  + '请安装 Inkscape（macOS：brew install --cask inkscape；Ubuntu/Debian：sudo apt install inkscape；Windows：winget install Inkscape.Inkscape），'
  + '或通过 Config.inkscapeExecutable / DSH_INKSCAPE 指定可执行文件路径。'

const DESCRIPTION = [
  '生成或修改专利附图草稿并返回预览：按 type_id 与 figure_input 形状查草稿渲染器，渲染附图页 SVG（标注图号、必要时落版），同时跑渲染复核与形式合规核算，经既有 Inkscape 导出端口生成 PNG 预览。',
  '',
  '草稿路线不走 PDIR：不需要规划或语义审批 receipt，不写验收记录与交付证据。首次调用（没有草稿时）省略 expected_revision 建立修订号 1；再次调用必须传入当前草稿的 expected_revision（即上次返回的 revision），每次调用生成下一个修订号；修订号与当前不一致时按 file_stale_version 拒绝，请先读取草稿状态再重试。',
  '',
  '输入有两种形状。① 矢量渲染器（直绘图型 mechanical.section / electrical.circuit / mechanical.plot / software.sequence / appearance.view）：figure_input 使用与 generate_patent_figure 相同的字段（sections / circuit / plot / sequence / appearance_views，可选 view_name、invention_name、require_explicit_hatch、require_cutting_marks）。② Open CAD Studio 绘制（mechanical.section / electrical.circuit / mechanical.plot）：figure_input 为 {"entities":[...], "base_drawing_path"?: "..."}，实体 type 取 line/polyline/circle/arc/text/hatch，role 取 ink/leader/numeral/centerline/hatch/annotation/caption（剖视允许全部，电路与曲线不允许 hatch/centerline）；给 base_drawing_path（相对案卷目录的 DWG/DXF 底图）时在客户底图上绘制、不改写底图文件与原有图层。走 Open CAD Studio 绘制时会在图形正下方自画图号，输出附 dxf_path（先存中间 DXF 再出 A4 SVG 页），需要本机 OpenCADStudio 2026.53。',
  '',
  '返回 findings：渲染复核的阻断级发现记为 error、提示级记为 warning；合规核算保留 error/warning/info 与 notAssessed。草稿不需要审批；定稿与正式交付由后续工具承接。预览导出需要本机 Inkscape（缺失时返回 setup_required）。',
].join('\n')

/** 草稿工具注入依赖：目录与法域、体例解析、预览导出端口、OCS 端口与复核阈值。 */
export type DraftPatentFigureDeps = {
  /** 工作目录基准，缺省用会话目录解析器或进程目录。 */
  readonly cwd?: string
  /** 会话目录解析器。 */
  readonly resolveCwd?: ToolCwdResolver
  /** 部署的案卷工作根（`workbenchCaseRoot`）。 */
  readonly workRoot?: string
  /** 案号允许路径形式（绝对路径或含分隔符）；缺省 false。 */
  readonly allowCasePath?: boolean
  /** 目标法域，缺省 cnipa。 */
  readonly targetOffice?: TargetOffice
  /** 体例解析端口；缺省用内置体例默认。 */
  readonly resolveStyle?: (request: {
    readonly office: TargetOffice
    readonly typeId: DrawingTypeId
  }) => Promise<ResolvedStyle>
  /** 预览导出端口（宿主注入）；缺省时按 setup_required 失败。 */
  readonly exportFigure?: ExportFigurePort | undefined
  /** Open CAD Studio 绘制端口；缺省时 OCS 输入形状按 setup_required 失败。 */
  readonly ocs?: DraftOcsPort | undefined
  /** 部署的图面文字字号（毫米）。 */
  readonly figureFontMm?: number
  /** 引线走廊净距（毫米）。 */
  readonly leaderClearanceMm?: number
  /** 剖视图必须给出剖切位置符号。 */
  readonly requireCuttingMarks?: boolean
  /** 引线非部件端到标号净距（毫米）。 */
  readonly leaderLabelGapMm?: number
  /** 标号净距容差（毫米）。 */
  readonly leaderLabelGapToleranceMm?: number
  /** 渲染复核的图面字高下限（毫米）。 */
  readonly minFontMm?: number
  /** 合规核算的缩印线宽下限（毫米）。 */
  readonly minStrokeWidthThresholdMm?: number
  /** 合规核算的图面字高内控下限（毫米）。 */
  readonly minCharHeightThresholdMm?: number
}

/** 草稿发现的可序列化输出。 */
type DraftFindingOutput = {
  readonly check: string
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
  readonly notAssessed?: boolean
}

const FINDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    check: { type: 'string', required: true },
    severity: { type: 'string', enum: ['error', 'warning', 'info'], required: true },
    message: { type: 'string', required: true },
    notAssessed: { type: 'boolean' },
  },
} as const

/**
 * 把草稿渲染错误映射为工具错误。
 * @param error - 渲染器抛出的错误。
 * @returns 带工具错误码的 `PatentToolError`。
 */
function mapRenderError(error: DraftRenderError): PatentToolError {
  let code: 'invalid_tool_input' | 'setup_required' | 'tool_aborted' | 'tool_execution_failed' = 'tool_execution_failed'
  if (error.code === 'invalid-input') code = 'invalid_tool_input'
  else if (error.code === 'setup-required') code = 'setup_required'
  else if (error.code === 'aborted') code = 'tool_aborted'
  return new PatentToolError(code, error.message, { tool: TOOL })
}

/**
 * 把草稿发现投影为工具输出行。
 * @param finding - 草稿状态里的发现。
 * @returns 可序列化的发现项。
 */
function toFindingOutput(finding: FigureDraftFinding): DraftFindingOutput {
  return {
    check: finding.check,
    severity: finding.severity,
    message: finding.message,
    ...(finding.notAssessed === true ? { notAssessed: true } : {}),
  }
}

/**
 * Build the `draft_patent_figure` tool over the injected renderers, style resolver, preview port, OCS port, and thresholds.
 * @param deps - working directory/root, target office, style resolver, preview export port, OCS port and check thresholds.
 * @returns a registry-ready tool definition.
 */
export function createDraftPatentFigureTool(deps: DraftPatentFigureDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: DESCRIPTION,
    parameters: {
      case_id: { type: 'string', required: true, description: '案号（与部署工作根配合解析案卷目录）' },
      figure_number: { type: 'integer', required: true, description: '图号，从 1 起；同一案卷同一图号一份草稿' },
      type_id: {
        type: 'string',
        required: true,
        description: `规范图型 id（如 mechanical.section）；当前草稿路线支持：${draftRendererTypeIds().join('、')}`,
      },
      figure_input: {
        type: 'json',
        required: true,
        description: '该图型的结构化输入对象：矢量形状用 generate_patent_figure 同名字段（sections / circuit / plot / sequence / appearance_views 等）；Open CAD Studio 形状用 {"entities":[...], "base_drawing_path"?: "..."}（实体 type 取 line/polyline/circle/arc/text/hatch，role 取 ink/leader/numeral/centerline/hatch/annotation/caption）',
      },
      expected_revision: {
        type: 'integer',
        description: '修改已有草稿时的基线修订号（上次返回的 revision）；新建草稿时省略。与当前修订号不一致按 file_stale_version 拒绝',
      },
      figure_count: {
        type: 'integer',
        description: '可选：全案附图总数（≥ figure_number）；多图案中图号写法与图号入图按它决定（缺省取 max(1, figure_number)），并随草稿保存供定稿合规复核',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          revision: { type: 'integer', required: true },
          status: { type: 'string', enum: ['draft', 'finalized'], required: true },
          svg_path: { type: 'string', required: true },
          preview_path: { type: 'string', required: true },
          svg_digest: { type: 'string', required: true },
          dxf_path: { type: 'string' },
          findings: { type: 'array', required: true, items: FINDING_SCHEMA },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const counts = { error: 0, warning: 0, info: 0 }
        for (const finding of value.findings) counts[finding.severity] += 1
        const lines = [
          `附图草稿 修订号 ${String(value.revision)}（${value.status}）`,
          `草稿 SVG：${value.svg_path}`,
          ...(value.dxf_path === undefined ? [] : [`中间 DXF：${value.dxf_path}`]),
          `预览 PNG：${value.preview_path}`,
          `发现：error ${String(counts.error)} / warning ${String(counts.warning)} / info ${String(counts.info)}`,
        ]
        for (const finding of value.findings) {
          lines.push(`- [${finding.severity}] ${finding.check}：${finding.message}`)
        }
        for (const warning of value.warnings) lines.push(`提示：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec: ToolRunContext) {
      const cwd = await callCwd(deps, exec)
      const caseId = args.case_id
      const figureNumber = requireFigureNumber(args.figure_number, TOOL)
      const typeResolution = resolveDrawingType(args.type_id)
      if (!typeResolution.ok) {
        throw new PatentToolError('invalid_tool_input', `type_id 未登记：${typeResolution.message}`, { tool: TOOL })
      }
      if (typeResolution.type.id !== args.type_id) {
        throw new PatentToolError('invalid_tool_input', `type_id 必须写规范 id：收到 ${args.type_id}，应为 ${typeResolution.type.id}`, { tool: TOOL })
      }
      const typeId = typeResolution.type.id
      if (!isRecord(args.figure_input)) {
        throw new PatentToolError('invalid_tool_input', 'figure_input 必须是 JSON 对象', { tool: TOOL })
      }
      const input: FigureDraftInput = args.figure_input
      const renderer = findDraftRenderer(typeId, input)
      if (renderer === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          `draft_patent_figure 尚未接入图型 ${typeId} 与该 figure_input 形状的草稿渲染；当前支持图型：${draftRendererTypeIds().join('、')}（矢量输入字段或 {"entities":[...]} 的 OCS 绘制输入）`,
          { tool: TOOL },
        )
      }
      const caseDir = resolveFigureDraftCaseDir({
        caseId,
        cwd,
        workRoot: deps.workRoot,
        allowCasePath: deps.allowCasePath,
        tool: TOOL,
      })

      const current = await readFigureDraftForTool(caseDir, figureNumber, TOOL)
      const expected = args.expected_revision
      if (current === undefined) {
        if (expected !== undefined) {
          throw new PatentToolError(
            'file_stale_version',
            `案卷 ${caseId} 图 ${figureNumber} 没有草稿，无法按基线修订号 ${String(expected)} 修改；新建草稿请省略 expected_revision`,
            { tool: TOOL },
          )
        }
      } else if (expected === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          `案卷 ${caseId} 图 ${figureNumber} 已有草稿（修订号 ${current.revision}，状态 ${current.status}）；修改或重出请传 expected_revision=${current.revision}`,
          { tool: TOOL },
        )
      } else if (expected !== current.revision) {
        throw new PatentToolError(
          'file_stale_version',
          `附图草稿修订号已变化：基线 ${String(expected)}，当前 ${current.revision}；请按当前修订号重试`,
          { tool: TOOL, expectedRevision: expected, actualRevision: current.revision },
        )
      }

      const office = deps.targetOffice ?? 'cnipa'
      const profile = officeProfile(office)
      const requestedFigureCount = args.figure_count
      if (requestedFigureCount !== undefined
        && (!Number.isInteger(requestedFigureCount) || requestedFigureCount < figureNumber)) {
        throw new PatentToolError(
          'invalid_tool_input',
          `figure_count 必须是不小于图号 ${figureNumber} 的整数：${String(requestedFigureCount)}`,
          { tool: TOOL },
        )
      }
      const figureCount = requestedFigureCount ?? Math.max(1, figureNumber)
      const caption = resolveFigureCaption(
        { figure_number: figureNumber, figure_count: figureCount },
        { profile, suffix: '', tool: 'draft_patent_figure' },
      )
      const draftDir = dirname(figureDraftPath(caseDir, figureNumber))
      const svgPath = join(draftDir, `fig-${figureNumber}.svg`)
      const dxfPath = join(draftDir, `fig-${figureNumber}.dxf`)
      const previewPath = join(draftDir, `fig-${figureNumber}.preview.png`)
      await mkdir(draftDir, { recursive: true })

      const style = deps.resolveStyle === undefined ? undefined : await deps.resolveStyle({ office, typeId })
      let rendered
      try {
        rendered = await renderer.render({
          typeId,
          input,
          ...(style === undefined ? {} : { style }),
          ...(deps.figureFontMm === undefined ? {} : { fontMm: deps.figureFontMm }),
          ...(deps.leaderClearanceMm === undefined ? {} : { leaderClearanceMm: deps.leaderClearanceMm }),
          ...(deps.requireCuttingMarks === undefined ? {} : { requireCuttingMarks: deps.requireCuttingMarks }),
          caseDir,
          outputs: { svgPath, dxfPath },
          ...(caption === undefined ? {} : { caption }),
          captionFontMm: DEFAULT_CAPTION_FONT_MM,
          ...(deps.ocs === undefined ? {} : { ocs: deps.ocs }),
          signal: exec.signal,
        })
      } catch (error) {
        if (error instanceof DraftRenderError) throw mapRenderError(error)
        throw error
      }

      let pageSvg: string
      let layoutMetrics: SubmissionPageMetrics | undefined
      if (rendered.kind === 'figure') {
        try {
          const page = buildSubmissionPage({
            drawingSvg: rendered.svg,
            profile,
            ...(caption === undefined ? {} : { caption }),
            ...(deps.figureFontMm === undefined ? {} : { bodyFontSize: deps.figureFontMm }),
            rotateDeg: 0,
          })
          pageSvg = page.svg
          layoutMetrics = page.metrics
        } catch (error) {
          if (error instanceof SvgAnnotateError || error instanceof RangeError) {
            throw new PatentToolError('invalid_tool_input', `附图落版失败：${error.message}`, { tool: TOOL })
          }
          throw error
        }
      } else {
        pageSvg = rendered.svg
      }

      const renderOptions: FigureDraftRenderOptions = {
        textClearanceMm: clearanceMmForFigure(draftVectorLegacyType(typeId) ?? typeId),
        ...(deps.minFontMm === undefined ? {} : { minFontMm: deps.minFontMm }),
        ...(deps.leaderLabelGapMm === undefined ? {} : { labelGapMm: deps.leaderLabelGapMm }),
        ...(deps.leaderLabelGapToleranceMm === undefined ? {} : { labelGapToleranceMm: deps.leaderLabelGapToleranceMm }),
      }
      let report
      try {
        report = checkFigureRendering(pageSvg, renderOptions)
      } catch (error) {
        if (error instanceof SvgAnnotateError) {
          throw new PatentToolError('invalid_tool_input', `附图复核被拒：${error.message}`, { tool: TOOL })
        }
        throw error
      }
      // OCS 出图已是落版页：按页面尺寸构造核算指标（pageScale 1，字高未声明时不判字高）。
      const metrics: SubmissionPageMetrics = layoutMetrics ?? {
        pageScale: 1,
        drawingWidthMm: report.widthMm ?? 0,
        drawingHeightMm: report.heightMm ?? 0,
        placedWidthMm: report.widthMm ?? 0,
        placedHeightMm: report.heightMm ?? 0,
      }
      const renderContext: FigureDraftRenderContext = {
        figureCount,
        hasCaption: caption !== undefined,
        metrics: {
          pageScale: metrics.pageScale,
          ...(metrics.charHeightMm === undefined ? {} : { charHeightMm: metrics.charHeightMm }),
          drawingWidthMm: metrics.drawingWidthMm,
          drawingHeightMm: metrics.drawingHeightMm,
          placedWidthMm: metrics.placedWidthMm,
          placedHeightMm: metrics.placedHeightMm,
        },
        renderOptions,
      }
      const minStrokeWidthMm = measureMinStrokeWidthMm(rendered.kind === 'figure' ? rendered.svg : pageSvg)
      const compliance = drawingComplianceChecks({
        profile,
        style: 'grayscale',
        figureCount,
        hasCaption: caption !== undefined,
        metrics,
        ...(minStrokeWidthMm === undefined ? {} : { minStrokeWidthMm }),
        ...(deps.minStrokeWidthThresholdMm === undefined ? {} : { minStrokeWidthThresholdMm: deps.minStrokeWidthThresholdMm }),
        ...(deps.minCharHeightThresholdMm === undefined ? {} : { minCharHeightThresholdMm: deps.minCharHeightThresholdMm }),
      })
      const findings: readonly FigureDraftFinding[] = [
        ...draftFindingsFromRenderCheck(report),
        ...draftFindingsFromCompliance(compliance),
      ]

      await writeFileAtomic(svgPath, pageSvg, { mode: 0o644 })
      const exportFigure = deps.exportFigure
      if (exportFigure === undefined) {
        throw new PatentToolError('setup_required', PREVIEW_SETUP_MESSAGE, { tool: TOOL })
      }
      const exported = await exportFigure({
        path: svgPath,
        outcomePath: previewPath,
        format: 'png',
        dpi: PREVIEW_DPI,
        signal: exec.signal,
      })
      if (!exported.ok) {
        if (exported.code === 'not_installed') {
          throw new PatentToolError('setup_required', PREVIEW_SETUP_MESSAGE, { tool: TOOL })
        }
        if (exported.code === 'aborted' || exec.signal.aborted) {
          throw new PatentToolError('tool_aborted', '预览 PNG 导出已取消', { tool: TOOL })
        }
        throw new PatentToolError('tool_execution_failed', `预览 PNG 导出失败：${exported.error}`, { tool: TOOL })
      }

      const render: FigureDraftRender = {
        svgDigest: sha256Hex(pageSvg),
        previewPath,
        findings,
        renderContext,
      }
      let next: FigureDraft
      try {
        next = current === undefined
          ? createFigureDraft({ caseId: brandString<CaseId>(caseId), figureNumber, typeId, input, render })
          : reviseFigureDraft(current, { expectedRevision: current.revision, typeId, input, render })
        await publishFigureDraft(caseDir, next, current === undefined ? null : current.revision)
      } catch (error) {
        throw mapFigureDraftError(error, TOOL)
      }
      return {
        revision: next.revision,
        status: next.status,
        svg_path: relative(cwd, svgPath),
        preview_path: relative(cwd, previewPath),
        svg_digest: render.svgDigest,
        ...(rendered.kind === 'page' ? { dxf_path: relative(cwd, rendered.dxfPath) } : {}),
        findings: findings.map(toFindingOutput),
        warnings: [...rendered.warnings],
      }
    },
  })
}
