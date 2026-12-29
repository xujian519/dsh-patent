/**
 * 附图交付链：落版、渲染复核、文字转路径与格式导出。
 *
 * 非 SVG 交付先出 SVG，再在这张中间图上依次落版、复核、转路径，最后由宿主
 * 注入的导出端口交给 Inkscape；导出失败时调用方决定退回直绘还是报错。每一步
 * 只改写传入的输出对象或中间文件，模块自身不持有跨调用状态。
 * @module @deepseek-ai/dsh-patent-tools/tool/figure-delivery
 */

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { SvgDxfError, svgToDxf } from '../figure/svg-to-dxf.ts'
import { clearanceMmForFigure } from '../figure/render-check.ts'
import { gateRenderedSvg, recordCheckedSvg } from '../figure/render-check-gate.ts'
import type { CheckedSvgRecord } from '../figure/render-check-gate.ts'
import { VectorFigureError, insertSvgDocumentTitle } from '../figure/vector-figure.ts'
import { isVectorFigureType } from '../figure/vector-figure-build.ts'
import { assertRendered } from './internal/render-outcome.ts'
import { applySubmissionPage, buildLayout, resolveSubmission } from './figure-submission.ts'
import type { SubmissionPlanInput } from './figure-submission.ts'
import { resolveFontPt } from './figure-run.ts'
import type { DotFormat } from '../figure/dot-builder.ts'
import type { GenerateFigureType, GeneratePatentFigureDeps, GeneratePatentFigureOutput } from './figure-input.ts'
import type { TargetOffice } from '../figure/office-profile.ts'

/** 落版参数中与法域无关的字段；目标法域单独解析后传入。 */
type SubmissionPlanFields = Omit<SubmissionPlanInput, 'target_office'>

/**
 * 在 DOT 绘出的 SVG 根元素后写入文档级标题。标题未给出或文件不是 SVG 时不读文件。
 * @param path - 渲染器写出的文件。
 * @param format - 该文件的格式；只有 svg 会写入。
 * @param title - 文档标题；未传时不写。
 * @throws PatentToolError('tool_execution_failed') 产物无法读回、写回失败或文件没有根 `<svg>` 开标签时。
 */
export async function stampDotDocumentTitle(path: string, format: DotFormat, title: string | undefined): Promise<void> {
  if (title === undefined || format !== 'svg') return
  let svg: string
  try {
    svg = await readFile(path, 'utf8')
  } catch (error) {
    throw new PatentToolError(
      'tool_execution_failed',
      `渲染已报告成功，但产物 ${path} 无法读回：${errorMessage(error)}`,
      { tool: 'generate_patent_figure' },
    )
  }
  let next: string
  try {
    next = insertSvgDocumentTitle(svg, title)
  } catch (error) {
    if (error instanceof VectorFigureError) {
      throw new PatentToolError('tool_execution_failed', error.message, { tool: 'generate_patent_figure' })
    }
    throw error
  }
  try {
    await writeFile(path, next, 'utf8')
  } catch (error) {
    throw new PatentToolError(
      'tool_execution_failed',
      `渲染已成功，但文档标题写回 ${path} 失败：${errorMessage(error)}`,
      { tool: 'generate_patent_figure' },
    )
  }
}

/**
 * 是否需要「SVG 全链」交付非 SVG：先出 SVG、落版、复核、文字转路径，再交 Inkscape 导出。
 *
 * 两种情况需要它——落版/复核/文字转路径只作用于 SVG，而矢量图型本来就只有 SVG 一条
 * 绘图通路（渲染器无法直接出 png/pdf）。没有注入导出端口时不走全链：渲染器直接出图，
 * 落版与复核的缺席由各自的警告说明。
 * @param args - the figure type, the requested format, the target office, and whether the export port is wired.
 * @returns 本次调用是否走全链。
 */
export function needsSvgChain(args: {
  figureType: GenerateFigureType
  format: DotFormat
  targetOffice: TargetOffice | undefined
  exportAvailable: boolean
}): boolean {
  if (args.format === 'svg' || !args.exportAvailable) return false
  return isVectorFigureType(args.figureType) || args.targetOffice !== undefined
}

/**
 * 复核一张已交付的 SVG：净距按图型分档，strict 按部署开关，面板编号进报告前缀。
 * 完成复核时把落版 SVG 哈希记进 `output.checkedSvgs`；未完成复核只留警告。
 * @param args - the deps carrying the strict switch, the delivered path, the output receiving warnings and hash
 * records, the figure type, and the panel suffix.
 */
async function checkDeliveredSvg(args: {
  deps: GeneratePatentFigureDeps
  path: string
  output: { warnings: string[]; checkedSvgs?: CheckedSvgRecord[] }
  figureType: GenerateFigureType
  suffix: string
}): Promise<void> {
  const result = await gateRenderedSvg({
    path: args.path,
    warnings: args.output.warnings,
    clearanceMm: clearanceMmForFigure(args.figureType),
    failOnFindings: args.deps.failOnRenderFindings === true,
    ...(args.deps.leaderLabelGapMm === undefined ? {} : { labelGapMm: args.deps.leaderLabelGapMm }),
    ...(args.deps.leaderLabelGapToleranceMm === undefined
      ? {}
      : { labelGapToleranceMm: args.deps.leaderLabelGapToleranceMm }),
    ...(args.deps.minSheetFillRatio === undefined ? {} : { minSheetFillRatio: args.deps.minSheetFillRatio }),
    tool: 'generate_patent_figure',
    ...(args.suffix === '' ? {} : { label: `面板 ${args.suffix} ` }),
  })
  recordCheckedSvg(args.output, args.path, result)
}

/**
 * SVG 全链的收尾：在中间 SVG 上落版、复核、转路径，再导出请求的格式。
 *
 * 三步的警告与复核哈希先攒在暂存输出里，导出成功才并入：导出失败时它们描述的
 * 交付物并不存在，逐条抛出去会误导用户。
 * @param args - the deps, the intermediate SVG and final paths, the layout input, the format, dpi, signal, and the output to extend.
 * @returns 'done' 表示导出成功；'fallback' 表示导出失败但调用方还有直绘通路可退回。
 * 回退时删掉本轮写出的 DXF，直绘的 png/pdf 不再带着另一张图的 DXF。
 * @throws PatentToolError 导出失败且该图型没有 SVG 直绘以外的通路时（`setup_required` / `tool_execution_failed`）。
 */
export async function finishSvgChain(args: {
  deps: GeneratePatentFigureDeps
  svgPath: string
  outcomePath: string
  input: SubmissionPlanFields
  suffix: string
  format: DotFormat
  dpi: number | undefined
  style: 'grayscale' | 'semantic'
  signal: AbortSignal
  output: GeneratePatentFigureOutput
  figureType: GenerateFigureType
  /** 渲染器直接出图的通路是否存在（矢量图型为 false：导出失败即无产物可交）。 */
  hasDirectRender: boolean
  /** 为 true 时在文字转路径之前另写一份可编辑 DXF。 */
  exportDxf: boolean
  /** 本次调用解析后的目标法域；undefined 表示不落版。 */
  targetOffice?: TargetOffice
}): Promise<'done' | 'fallback'> {
  const staged: GeneratePatentFigureOutput & { checkedSvgs: CheckedSvgRecord[] } = {
    ...args.output,
    warnings: [],
    checkedSvgs: [],
  }
  await layoutSubmissionPage({
    deps: args.deps,
    input: args.input,
    suffix: args.suffix,
    outcomePath: args.svgPath,
    format: 'svg',
    style: args.style,
    output: staged,
    ...(args.targetOffice === undefined ? {} : { targetOffice: args.targetOffice }),
    ...styleBodyFont(args.deps, args.figureType),
  })
  await checkDeliveredSvg({
    deps: args.deps,
    path: args.svgPath,
    output: staged,
    figureType: args.figureType,
    suffix: args.suffix,
  })
  const dxfWarningCount = args.output.warnings.length
  const priorDxfCount = args.output.dxfPaths?.length ?? 0
  if (args.exportDxf) await attachSiblingDxf(args.svgPath, args.output, 'generate_patent_figure')
  await outlineFigureText({ deps: args.deps, path: args.svgPath, format: 'svg', signal: args.signal, warnings: staged.warnings })
  const exported = await args.deps.exportFigure?.({
    path: args.svgPath,
    outcomePath: args.outcomePath,
    format: toExportFormat(args.format),
    ...(args.dpi === undefined ? {} : { dpi: args.dpi }),
    signal: args.signal,
  })
  if (exported !== undefined && exported.ok) {
    args.output.warnings.push(...staged.warnings)
    // 与警告同步并入：空数组表示本次没有完成复核的图，调用方不得当作已通过。
    args.output.checkedSvgs = staged.checkedSvgs
    if (staged.layout !== undefined) args.output.layout = staged.layout
    return 'done'
  }
  /* v8 ignore next -- chain implies the export port is wired, so the call always returns an outcome */
  const reason = exported === undefined ? '宿主未注入格式导出端口' : exported.error
  if (!args.hasDirectRender) {
    throw new PatentToolError(exported?.code === 'not_installed' ? 'setup_required' : 'tool_execution_failed', `导出 ${args.format} 失败：${reason}`, { tool: 'generate_patent_figure' })
  }
  if (args.exportDxf) await discardChainDxf(args.output, dxfWarningCount, priorDxfCount)
  args.output.warnings.push(`未能导出 ${args.format}：${reason}；落版、渲染复核与文字转路径未生效（它们只作用于 SVG），改由渲染器直接出图`)
  return 'fallback'
}

/**
 * DOT 附图的交付：SVG 全链成功即交付；导出失败时按请求格式重建 DOT 并直绘。
 *
 * 引线只在 SVG 后处理里写入，直绘产物带不上它，故回退时由 `renderDirect` 重建
 * 关闭引线的 DOT（恢复内嵌标号）。单图与面板共用这一顺序，`leadersDelivered`
 * 让调用方据交付物实况告警，而不是按请求推断。
 * @param args - the deps, the delivery decision, the rendered SVG, the layout input, and the direct-render rebuild.
 * @returns 最终交付路径，以及交付物是否带引线标号。
 */
export async function deliverDotFigure(args: {
  deps: GeneratePatentFigureDeps
  chain: boolean
  format: DotFormat
  /** 首次渲染产物（全链时是中间 SVG，否则就是交付图）。 */
  svgPath: string
  /** 首张 SVG 上是否已放置引线。 */
  leadersActive: boolean
  input: SubmissionPlanFields
  /** 面板后缀（单图为 `''`）。 */
  suffix: string
  figureType: GenerateFigureType
  dpi: number | undefined
  style: 'grayscale' | 'semantic'
  signal: AbortSignal
  output: GeneratePatentFigureOutput
  exportDxf: boolean
  /** 本次调用解析后的目标法域；undefined 表示不落版。 */
  targetOffice?: TargetOffice
  /** 非全链交付时是否对 SVG 做渲染复核。 */
  check: boolean
  /** 按请求格式重建 DOT（关闭引线）并直绘；返回交付路径。 */
  renderDirect: () => Promise<string>
}): Promise<{ path: string; leadersDelivered: boolean }> {
  if (args.chain) {
    const outcome = await finishSvgChain({
      deps: args.deps,
      svgPath: args.svgPath,
      outcomePath: args.output.absolutePath,
      input: args.input,
      suffix: args.suffix,
      format: args.format,
      figureType: args.figureType,
      dpi: args.dpi,
      style: args.style,
      signal: args.signal,
      output: args.output,
      hasDirectRender: true,
      exportDxf: args.exportDxf,
      ...(args.targetOffice === undefined ? {} : { targetOffice: args.targetOffice }),
    })
    if (outcome === 'done') return { path: args.svgPath, leadersDelivered: args.leadersActive }
    const path = await args.renderDirect()
    await finishDirectRender({
      deps: args.deps,
      outcomePath: path,
      input: args.input,
      suffix: args.suffix,
      format: args.format,
      check: false,
      figureType: args.figureType,
      style: args.style,
      signal: args.signal,
      output: args.output,
      exportDxf: args.exportDxf,
      ...(args.targetOffice === undefined ? {} : { targetOffice: args.targetOffice }),
    })
    return { path, leadersDelivered: false }
  }
  await finishDirectRender({
    deps: args.deps,
    outcomePath: args.svgPath,
    input: args.input,
    suffix: args.suffix,
    format: args.format,
    check: args.check,
    figureType: args.figureType,
    style: args.style,
    signal: args.signal,
    output: args.output,
    exportDxf: args.exportDxf,
    ...(args.targetOffice === undefined ? {} : { targetOffice: args.targetOffice }),
  })
  return { path: args.svgPath, leadersDelivered: args.leadersActive }
}

/**
 * 渲染器直绘路径的收尾：落版、按需复核、文字转路径。全链回退时也走这里——那时
 * 交付物是渲染器的原始产物，这三步应按各自对非 SVG 的既有规则给出警告。
 * 复核成功时把落版 SVG 哈希写入 `output.checkedSvgs`。
 * @param args - the deps, the delivered path and format, whether to run the render check, the signal, and the warning sink.
 */
export async function finishDirectRender(args: {
  deps: GeneratePatentFigureDeps
  outcomePath: string
  input: SubmissionPlanFields
  suffix: string
  format: DotFormat
  check: boolean
  style: 'grayscale' | 'semantic'
  signal: AbortSignal
  output: GeneratePatentFigureOutput
  figureType: GenerateFigureType
  /** 为 true 时在文字转路径之前另写一份可编辑 DXF。非 SVG 且尚未写出 DXF 时只记警告。 */
  exportDxf: boolean
  /** 本次调用解析后的目标法域；undefined 表示不落版。 */
  targetOffice?: TargetOffice
}): Promise<void> {
  await layoutSubmissionPage({
    deps: args.deps,
    input: args.input,
    suffix: args.suffix,
    outcomePath: args.outcomePath,
    format: args.format,
    style: args.style,
    output: args.output,
    ...(args.targetOffice === undefined ? {} : { targetOffice: args.targetOffice }),
    ...styleBodyFont(args.deps, args.figureType),
  })
  if (args.check) {
    await checkDeliveredSvg({
      deps: args.deps,
      path: args.outcomePath,
      output: args.output,
      figureType: args.figureType,
      suffix: args.suffix,
    })
  } else if (args.deps.failOnRenderFindings === true) {
    args.output.warnings.push('渲染复核未执行（该格式走渲染器直绘、没有 SVG 可量测）：figureFailOnRenderFindings 对本次输出不生效')
  }
  if (args.exportDxf) {
    if (args.format === 'svg') await attachSiblingDxf(args.outcomePath, args.output, 'generate_patent_figure')
    else if (args.output.dxfPaths === undefined) args.output.warnings.push('没有 SVG，未写 DXF')
  }
  await outlineFigureText({
    deps: args.deps,
    path: args.outcomePath,
    format: args.format,
    signal: args.signal,
    warnings: args.output.warnings,
  })
}

/**
 * 导出失败、改走直绘时，删掉本轮写出的 DXF，并撤回它带上的警告。
 * @param output - 工具输出。
 * @param warningCount - 写 DXF 之前的警告条数。
 * @param priorDxf - 写 DXF 之前已有的路径条数。
 */
async function discardChainDxf(
  output: GeneratePatentFigureOutput,
  warningCount: number,
  priorDxf: number,
): Promise<void> {
  const paths = output.dxfPaths
  /* v8 ignore next -- attachSiblingDxf 成功后才调用，dxfPaths 已在 */
  if (paths === undefined) return
  for (const path of paths.slice(priorDxf)) await rm(path, { force: true })
  output.warnings.splice(warningCount)
  if (priorDxf === 0) {
    delete output.dxfPaths
    return
  }
  output.dxfPaths = paths.slice(0, priorDxf)
}

/**
 * 在文字转路径之前，把 SVG 写成同名 DXF。转换失败时不留半成品文件。
 * 警告直接写入 `output`，不进落版暂存，避免 Inkscape 回退把它们丢掉。
 * @param svgPath - 已落版、尚未转路径的 SVG。
 * @param output - 工具输出；成功时追加 `dxfPaths` 与警告。
 * @param tool - 错误上的工具名。
 * @throws PatentToolError('invalid_tool_input') SVG 不能写成 DXF 时。
 */
export async function attachSiblingDxf(
  svgPath: string,
  output: { warnings: string[]; dxfPaths?: string[] },
  tool: 'generate_patent_figure' | 'generate_structure_figure',
): Promise<void> {
  const svg = await readFile(svgPath, 'utf8')
  let converted: ReturnType<typeof svgToDxf>
  try {
    converted = svgToDxf(svg)
  } catch (error) {
    /* v8 ignore next -- svgToDxf rejects only with SvgDxfError */
    if (!(error instanceof SvgDxfError)) throw error
    throw new PatentToolError('invalid_tool_input', error.message, { tool })
  }
  const path = join(parse(svgPath).dir, `${parse(svgPath).name}.dxf`)
  await writeFileAtomic(path, converted.dxf, { mode: 0o644 })
  output.warnings.push(...converted.warnings)
  output.dxfPaths = [...(output.dxfPaths ?? []), path]
}

/** 导出格式窄化（全链只在非 SVG 时启用）。 */
function toExportFormat(format: DotFormat): 'png' | 'pdf' {
  /* v8 ignore next -- 全链由 needsSvgChain 保证只在 png/pdf 时启用 */
  if (format !== 'png' && format !== 'pdf') throw new PatentToolError('invalid_tool_input', `不支持的导出格式：${format}`, { tool: 'generate_patent_figure' })
  return format
}

/**
 * 落版核算用的正文字号（用户单位）：直绘图型的用户单位是毫米，DOT 图是 pt；
 * 未配置图面字号（Config.figureFontMm）时 undefined，落版核算沿用历史默认 10pt。
 * @param deps - the tool dependencies (carrying the deployment figure font size).
 * @param figureType - the figure type of this render.
 * @returns the body font size in the artifact's user units; undefined when unconfigured.
 */
function bodyFontFor(deps: GeneratePatentFigureDeps, figureType: GenerateFigureType): number | undefined {
  const mm = deps.figureFontMm
  if (mm === undefined) return undefined
  return isVectorFigureType(figureType) ? mm : resolveFontPt(mm)
}

/**
 * 落版参数里的正文字号字段：未配置图面字号时不带该字段（exactOptionalPropertyTypes）。
 * @param deps - the tool dependencies (carrying the deployment figure font size).
 * @param figureType - the figure type of this render.
 * @returns the field to spread into the layout call.
 */
function styleBodyFont(deps: GeneratePatentFigureDeps, figureType: GenerateFigureType): { bodyFontSize?: number } {
  const size = bodyFontFor(deps, figureType)
  return size === undefined ? {} : { bodyFontSize: size }
}

/**
 * 落版与合规核算：给定 target_office 时把图形落到该法域幅面，并把结果挂到输出上。
 * @param args - the input, the panel suffix (`''` for the single path), the rendered path, the format, the style, and the output to extend.
 */
async function layoutSubmissionPage(args: {
  deps: GeneratePatentFigureDeps
  input: SubmissionPlanFields
  suffix: string
  outcomePath: string
  format: DotFormat
  style: 'grayscale' | 'semantic'
  output: GeneratePatentFigureOutput
  /** 本次调用解析后的目标法域；undefined 表示不落版。 */
  targetOffice?: TargetOffice
  /** 图面字号（用户单位）：DOT 图为 pt、直绘图型为毫米；未配置时 undefined。 */
  bodyFontSize?: number
}): Promise<void> {
  const legacy: {
    sheet_number?: boolean | undefined
    sheet_index?: number | undefined
    sheet_total?: number | undefined
    sheet_font_mm?: number | undefined
  } = args.input
  if (
    legacy.sheet_number !== undefined
    || legacy.sheet_index !== undefined
    || legacy.sheet_total !== undefined
    || legacy.sheet_font_mm !== undefined
  ) {
    args.output.warnings.push('弃用：页码已由文档层承载；sheet_number、sheet_index、sheet_total、sheet_font_mm 将在 2027-01-01 之后删除')
  }
  if (args.targetOffice !== undefined && (
    args.deps.pageSize !== undefined
    || args.deps.orientation !== undefined
    || args.deps.dpi !== undefined
    || args.deps.marginCm !== undefined
  )) {
    args.output.warnings.push('落版将按法域幅面重排，Graphviz 页属性仅影响源图')
  }
  const plan = resolveSubmission(
    args.targetOffice === undefined ? args.input : { ...args.input, target_office: args.targetOffice },
    args.suffix,
    args.bodyFontSize,
    args.deps.minCharHeightMm,
  )
  if (plan === undefined) return
  const applied = await applySubmissionPage(
    args.outcomePath,
    plan,
    args.format,
    args.output.warnings,
    args.deps.minStrokeWidthMm,
  )
  if (applied !== undefined) {
    args.output.layout = buildLayout(
      plan,
      applied,
      args.style,
      args.input.figure_count ?? Math.max(1, args.input.figure_number ?? 1),
      args.output.warnings,
    )
  }
}

/**
 * 文字转路径：把已落版文件里的 `<text>` 换成轮廓路径（Config.figureTextToPath）。
 *
 * 放在落版之后：落版会改写坐标与画布，先转的路径还得再被改写一次；转完不再有
 * 步骤解析文件（索引只记路径）。只对 SVG 生效——png/pdf 由渲染器按 Config.dotFont
 * 出字，那时给出「本参数不生效」的警告而不是静默忽略。
 * @param args - the deps, the finished path, the output format, the caller's cancel signal, and the warning sink.
 */
async function outlineFigureText(args: {
  deps: GeneratePatentFigureDeps
  path: string
  format: DotFormat
  signal: AbortSignal
  warnings: string[]
}): Promise<void> {
  const outline = args.deps.outlineText
  if (outline === undefined) return
  if (args.format !== 'svg') {
    args.warnings.push(`文字转路径（Config.figureTextToPath）仅对 SVG 输出生效；本次 ${args.format} 仍由渲染器按 Config.dotFont 出字`)
    return
  }
  const outcome = await outline({ path: args.path, signal: args.signal })
  assertRendered(outcome, 'generate_patent_figure')
}
