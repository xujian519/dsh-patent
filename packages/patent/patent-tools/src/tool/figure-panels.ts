/**
 * 多面板附图路径：FIG.1A/1B 共享一条连续标号系列，逐面板渲染后合并附图
 * 说明、标号表与附图索引。
 * @module @deepseek-ai/dsh-patent-tools/tool/figure-panels
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { DotBuildError, resolvePageBundle } from '../figure/dot-builder.ts'
import type { DotPageBundle, NumeralAssignment } from '../figure/dot-builder.ts'
import { figureSentence } from '../figure/figure-description.ts'
import { figureWordingWarnings } from '../figure/wording-rules.ts'
import { assertInputsMatchFigureType, collectComponents, collectFigureWording, dotDocumentTitle, figureViewName, inferFigureType, presentStructuralFields, presentVectorFields, readNumerals, resolveFamilySeeds, toFigureType } from './figure-input.ts'
import type { DotFigureType, GeneratePatentFigureInput, GeneratePatentFigureOutput, GeneratePatentFigurePanelInput, StructuralFigureInput } from './figure-input.ts'
import { buildOutput, indexAnalysis, registerFigureNumerals, upsertFigureIndex } from './figure-output.ts'
import { findMatterRoot } from './internal/matter-root.ts'
import { annotateRenderedSvg, buildFigureDot, resolveLeaderOptions } from './figure-render-plan.ts'
import { assertRendered } from './internal/render-outcome.ts'
import { deliverDotFigure, needsSvgChain, stampDotDocumentTitle } from './figure-delivery.ts'
import { resolveFigureWriteDir } from './figure-write-dir.ts'
import { allocateFigureNumerals, resolveFigureNumber, resolveFigureStyle, resolveFontPt } from './figure-run.ts'
import type { FigureContext } from './figure-run.ts'

/** 面板的结构输入：面板 schema 已把图型限制为 DOT 图型，此处按该约束收窄。 */
type PanelStructural = StructuralFigureInput & { figure_type: DotFigureType }

/** 一个面板的构建计划：文件后缀、收窄后的图型、引线开关与结构输入。 */
type PanelPlan = {
  suffix: string
  figureType: DotFigureType
  leaderLines: boolean
  structural: PanelStructural
}

/** 多面板一次调用中逐面板复用的数据：标号分配结果、字体与落版参数。 */
type PanelRun = {
  input: GeneratePatentFigureInput
  context: FigureContext
  figureNumber: number
  outputDir: string
  fontName: string
  fontPt: number | undefined
  pageBundle: DotPageBundle | undefined
  assignments: readonly NumeralAssignment[]
}

/** 构建一个面板 DOT 所需的参数；分配前的预检与正式渲染共用。 */
type PanelBuildEnv = {
  figureNumber: number
  fontName: string
  fontPt: number | undefined
  pageBundle: DotPageBundle | undefined
  numeralStep: number | undefined
  style: FigureContext['style']
}

/**
 * 把一个面板构建为 DOT，并把构建器错误译成工具错误。
 * @param panel - 面板计划。
 * @param env - 图号、字体、落版与配色。
 * @param numeralsForBuilder - 本面板组件 id → 标号。
 * @param leaderLinesActive - 本面板是否走引线标号。
 * @returns DOT 文本。
 * @throws PatentToolError 图面内容违反构建器约束时。
 */
function buildPanelDot(
  panel: PanelPlan,
  env: PanelBuildEnv,
  numeralsForBuilder: Record<string, string>,
  leaderLinesActive: boolean,
): string {
  try {
    return buildFigureDot(panel.structural, {
      figureNumber: env.figureNumber,
      numeralsForBuilder,
      numeralStep: env.numeralStep,
      style: env.style,
      fontName: env.fontName,
      fontPt: env.fontPt,
      pageBundle: env.pageBundle,
      leaderLinesActive,
    })
  } catch (error) {
    /* v8 ignore start -- builders only throw DotBuildError; keep the rethrow loud for invariant drift */
    if (error instanceof DotBuildError) {
      throw new PatentToolError('invalid_tool_input', `附图内容校验失败（面板 ${panel.suffix}）：${error.message}`, { tool: 'generate_patent_figure' })
    }
    throw error
    /* v8 ignore stop */
  }
}

/**
 * panels 模式：全部面板组件并入一次 assignNumerals（FIG.1A/1B 共享连续系列），
 * 逐面板构建/渲染/标注后合并输出。
 * @param input - the model-supplied input.
 * @param context - the resolved run parameters.
 * @returns the merged output for every panel.
 */
export async function generatePanels(
  input: GeneratePatentFigureInput,
  context: FigureContext,
): Promise<GeneratePatentFigureOutput> {
  const { deps, cwd } = context
  /* v8 ignore next -- execute() only dispatches here with panels present; ?? guards standalone library callers */
  const panels = input.panels ?? []
  assertPanelInput(input, panels)
  const figureNumber = resolveFigureNumber(input.figure_number)
  const panelStructurals = toPanelStructurals(panels, input)
  const allComponents = panelStructurals.flatMap(ps => collectComponents(ps.structural, `面板 ${ps.suffix}`))
  const fontName = (deps.resolveFont ?? ((): string => 'Helvetica'))(allComponents.map(c => c.label))
  const familySeeds = await resolveFamilySeeds(input.figure_family, allComponents, deps)
  // 显式标号优先级：面板 numerals > 顶层 numerals > 家族种子。
  const panelNumerals: Record<string, string> = {}
  for (const panel of panels) {
    for (const [id, numeral] of Object.entries(readNumerals(panel.numerals, `面板 ${panel.suffix}`))) {
      panelNumerals[id] = numeral
    }
  }
  const explicit: Record<string, string> = {
    ...readNumerals(input.numerals, '顶层'),
    ...panelNumerals,
  }
  const fontPt = resolveFontPt(deps.figureFontMm)
  const pageBundle = resolvePageBundle({
    pageSize: input.page_size ?? deps.pageSize,
    orientation: input.orient ?? deps.orientation,
    dpi: input.dpi ?? deps.dpi,
    marginCm: input.margin ?? deps.marginCm,
  })
  const buildEnv: PanelBuildEnv = {
    figureNumber, fontName, fontPt, pageBundle, numeralStep: input.numeral_step, style: context.style,
  }
  // 标号分配会先提交到标号表；提交前先用同一组显式/候选/保留号在进程内预分配，
  // 构建每个面板的 DOT，让图面结构错误在标号被占用前暴露。正式渲染仍使用
  // 存储提交的 assignments。
  preflightPanels(panelStructurals, buildEnv, context)
  const assignments = await allocateFigureNumerals({
    deps,
    scope: input.figure_family,
    components: allComponents,
    figureNumber,
    explicit,
    preferred: familySeeds.explicit,
    numeralStart: input.numeral_start,
    numeralStep: input.numeral_step,
    reserved: familySeeds.reserved,
  })
  const outputDir = resolveFigureWriteDir(deps, cwd, input.case_id, 'generate_patent_figure')
  await mkdir(outputDir, { recursive: true })
  const run: PanelRun = {
    input, context, figureNumber, outputDir, fontName, fontPt, pageBundle, assignments,
  }
  const panelOutputs: { suffix: string; output: GeneratePatentFigureOutput }[] = []
  for (const ps of panelStructurals) {
    panelOutputs.push(await renderPanel(ps, run))
  }
  return mergePanelOutputs({ panelOutputs, panelStructurals, input, context })
}

/**
 * 分配前预检：为每个面板构建一次 DOT，暴露图面结构错误。
 * 预检使用顺序占位标号，不校验标号语义——标号冲突由 allocateFigureNumerals 在
 * 提交阶段原子判定；正式渲染仍使用标号表提交后的 assignments。
 * @param panels - 面板计划。
 * @param env - 构建参数。
 * @param context - 运行参数（格式、目标法域与导出能力决定引线开关）。
 * @throws PatentToolError 任一面板构建失败时。
 */
function preflightPanels(
  panels: readonly PanelPlan[],
  env: PanelBuildEnv,
  context: FigureContext,
): void {
  for (const panel of panels) {
    const components = collectComponents(panel.structural, `面板 ${panel.suffix}`)
    const numeralsForBuilder = Object.fromEntries(
      components.map((component, index) => [component.id, String(index + 1)]),
    )
    const chain = needsSvgChain({
      figureType: panel.figureType,
      format: context.format,
      targetOffice: context.targetOffice,
      exportAvailable: context.deps.exportFigure !== undefined,
    })
    buildPanelDot(panel, env, numeralsForBuilder, panel.leaderLines && (context.format === 'svg' || chain))
  }
}

/**
 * panels 模式的输入约束：与顶层结构输入互斥、列表非空、不接受 filename、后缀限字母数字下划线连字符。
 * @param input - the model-supplied input.
 * @param panels - the supplied panels.
 * @throws PatentToolError for each violated constraint.
 */
function assertPanelInput(input: GeneratePatentFigureInput, panels: readonly GeneratePatentFigurePanelInput[]): void {
  // Vector inputs are not panel fields, and sending one alongside `panels` would
  // otherwise be parsed, validated, and then silently dropped.
  const topLevelFields = [...presentStructuralFields(input), ...presentVectorFields(input)].map(p => p.field)
  if (topLevelFields.length > 0) {
    throw new PatentToolError('invalid_tool_input', `panels 不能与顶层结构输入（${topLevelFields.join('、')}）同时提供`, { tool: 'generate_patent_figure' })
  }
  if (panels.length === 0) {
    throw new PatentToolError('invalid_tool_input', 'panels 不能为空列表', { tool: 'generate_patent_figure' })
  }
  if (input.filename !== undefined) {
    throw new PatentToolError('invalid_tool_input', 'panels 模式按 figN<suffix> 命名输出文件，不接受 filename', { tool: 'generate_patent_figure' })
  }
  const suffixes = new Set<string>()
  for (const panel of panels) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(panel.suffix)) {
      throw new PatentToolError('invalid_tool_input', `面板后缀必须以字母开头，且只能包含字母/数字/下划线/连字符：${panel.suffix}`, { tool: 'generate_patent_figure' })
    }
    // Compare case-insensitively: fig1A.svg and fig1a.svg are one file on
    // case-insensitive filesystems, so the second panel would overwrite the first.
    const normalized = panel.suffix.toLowerCase()
    if (suffixes.has(normalized)) {
      throw new PatentToolError('invalid_tool_input', `面板后缀重复：${panel.suffix}（每个面板必须使用不同后缀，否则会覆盖同一输出文件）`, { tool: 'generate_patent_figure' })
    }
    suffixes.add(normalized)
  }
}

/**
 * 逐面板解析图型（缺省推断）并构造结构化输入；引线标号按面板图型取默认。
 * @param panels - the supplied panels.
 * @param input - the top-level input the panel fields inherit from.
 * @returns one plan per panel, in supplied order.
 */
function toPanelStructurals(
  panels: readonly GeneratePatentFigurePanelInput[],
  input: GeneratePatentFigureInput,
): PanelPlan[] {
  return panels.map((panel) => {
    // schema 层已把面板图型限制为 DOT 图型（矢量图型字段不在面板 schema 内），此处按该约束收窄。
    const figureType = (panel.figure_type ?? inferFigureType(panel, `面板 ${panel.suffix}`)) as DotFigureType
    assertInputsMatchFigureType(panel, figureType, `面板 ${panel.suffix}`)
    return {
      suffix: panel.suffix,
      figureType,
      // 顶层 leader_lines 强制全部面板；缺省按面板图型取默认（框图/层级图开）。
      leaderLines: input.leader_lines ?? (figureType === 'block_diagram' || figureType === 'component_hierarchy'),
      structural: {
        figure_type: figureType,
        steps: panel.steps ?? [],
        states: panel.states ?? [],
        transitions: panel.transitions ?? [],
        blocks: panel.blocks ?? [],
        connections: panel.connections ?? [],
        tree: panel.tree ?? [],
        template: panel.template,
        dot: panel.dot,
        invention_name: input.invention_name,
      } satisfies PanelStructural,
    }
  })
}

/**
 * 面板渲染：按该面板的组件子集取标号，构建并渲染，再标注引线、落版。
 * @param panel - the panel plan.
 * @param run - the data shared by every panel of this call.
 * @returns the panel suffix with its output record.
 */
async function renderPanel(
  panel: PanelPlan,
  run: PanelRun,
): Promise<{ suffix: string; output: GeneratePatentFigureOutput }> {
  const { deps, format } = run.context
  const drawingStyle = await resolveFigureStyle(run.context, panel.figureType)
  const panelIds = new Set(collectComponents(panel.structural, `面板 ${panel.suffix}`).map(c => c.id))
  const panelAssignments = run.assignments.filter(a => panelIds.has(a.id))
  const numeralsForBuilder = Object.fromEntries(panelAssignments.map(a => [a.id, a.numeral]))
  const numeralBy = new Map(panelAssignments.map(a => [a.id, a.numeral]))
  const chain = needsSvgChain({
    figureType: panel.figureType,
    format,
    targetOffice: run.context.targetOffice,
    exportAvailable: deps.exportFigure !== undefined,
  })
  const leaderLinesActive = panel.leaderLines && (format === 'svg' || chain)
  const buildEnv: PanelBuildEnv = {
    figureNumber: run.figureNumber,
    fontName: run.fontName,
    fontPt: run.fontPt,
    pageBundle: run.pageBundle,
    numeralStep: run.input.numeral_step,
    style: run.context.style,
  }
  const buildDot = (active: boolean): string => buildPanelDot(panel, buildEnv, numeralsForBuilder, active)
  const dot = buildDot(leaderLinesActive)
  const outcome = await deps.render({
    dot,
    filename: `fig${run.figureNumber}${panel.suffix}`,
    format: chain ? 'svg' : format,
    engine: run.context.engine,
    outputDir: run.outputDir,
    signal: run.context.signal,
  })
  assertRendered(outcome, 'generate_patent_figure')
  const output = buildOutput(panel.structural, {
    cwd: run.context.cwd,
    outcomePath: chain ? outcome.path.replace(/\.svg$/, `.${format}`) : outcome.path,
    figureNumber: run.figureNumber,
    format,
    engine: run.context.engine,
    figureType: toFigureType(panel.figureType),
    numeralBy,
    suffix: panel.suffix,
    ...(run.input.view_name === undefined ? {} : { viewName: run.input.view_name }),
  })
  if (leaderLinesActive) {
    await annotateRenderedSvg(outcome.path, output.numeralMap, output.warnings, {
      ...resolveLeaderOptions(deps, panel.figureType, drawingStyle),
      fontFamily: run.fontName,
    })
  }
  const documentTitle = dotDocumentTitle(run.input.invention_name, toFigureType(panel.figureType), run.input.view_name)
  await stampDotDocumentTitle(outcome.path, chain ? 'svg' : format, documentTitle)
  // 全链成功后不再走直绘收尾；失败则按请求的格式重渲染一次，交付物与不带
  // target_office 时逐字节相同（`finishSvgChain` 已把未生效的原因写进警告）。
  const delivered = await deliverDotFigure({
    deps,
    chain,
    format,
    svgPath: outcome.path,
    leadersActive: leaderLinesActive,
    input: run.input,
    suffix: panel.suffix,
    figureType: panel.figureType,
    dpi: run.input.dpi ?? deps.dpi,
    style: run.context.style,
    signal: run.context.signal,
    output,
    exportDxf: run.input.export_dxf === true,
    /* v8 ignore next -- 面板只有给定 target_office 才会走全链；undefined 分支供库调用方。 */
    ...(run.context.targetOffice === undefined ? {} : { targetOffice: run.context.targetOffice }),
    // 与单图同源：SVG 面板走渲染复核，`failOnRenderFindings` 才会对 panels 生效。
    check: format === 'svg',
    renderDirect: async () => {
      // 引线只写在中间 SVG 上，直绘重渲染时关闭它并恢复内嵌标号。
      const direct = await deps.render({
        dot: buildDot(false),
        filename: `fig${run.figureNumber}${panel.suffix}`,
        format,
        engine: run.context.engine,
        outputDir: run.outputDir,
        signal: run.context.signal,
      })
      assertRendered(direct, 'generate_patent_figure')
      await stampDotDocumentTitle(direct.path, format, documentTitle)
      return direct.path
    },
  })
  if (panel.leaderLines && !delivered.leadersDelivered) {
    output.warnings.push(chain
      ? `引线标号未进入 ${format} 交付物（面板 ${panel.suffix}）：导出失败后直绘产物已恢复内嵌标号`
      : `引线标号仅支持 SVG 矢量输出；本次 ${format} 保持内嵌标号（面板 ${panel.suffix}）`)
  }
  // 每个面板写一份可供正式 PDIR 构建读取的规范化输入；panel_suffix 让构建侧
  // 使用 figN<suffix> 文件名与 fig-N<suffix> 图 id，共享图号而不互相覆盖。
  const figureInputText = canonicalJson({
    figure_number: run.figureNumber,
    panel_suffix: panel.suffix,
    ...panel.structural,
    numerals: numeralsForBuilder,
    ...(run.input.view_name === undefined ? {} : { view_name: run.input.view_name }),
    engine: run.context.engine,
  })
  const figureInputAbsolutePath = join(run.outputDir, `fig${run.figureNumber}${panel.suffix}.figure-input.json`)
  await writeFile(figureInputAbsolutePath, figureInputText, 'utf8')
  output.figureInputPath = relative(run.context.cwd, figureInputAbsolutePath)
  output.figureInputAbsolutePath = figureInputAbsolutePath
  output.figureInputSha256 = sha256Hex(figureInputText)
  return { suffix: panel.suffix, output }
}

/**
 * 合并各面板输出：面板句各一句 + 全部面板共用一条「图中」标号表，并写附图索引。
 * @param args - the panel outputs and plans, the top-level input, and the run parameters.
 * @returns the merged tool output.
 */
async function mergePanelOutputs(args: {
  panelOutputs: readonly { suffix: string; output: GeneratePatentFigureOutput }[]
  panelStructurals: readonly PanelPlan[]
  input: GeneratePatentFigureInput
  context: FigureContext
}): Promise<GeneratePatentFigureOutput> {
  const { panelOutputs, panelStructurals, input, context } = args
  const { deps, format, engine, style } = context
  const figureNumber = input.figure_number ?? 1
  // 跨面板共享的部件会各自出现在面板输出里；合并标号表只列一次，避免「图中」重复列举。
  const mergedNumerals = [...new Map(
    panelOutputs
      .flatMap(po => po.output.numeralMap)
      .map(item => [`${item.numeral}\u0000${item.label}`, item]),
  ).values()]
  const sentences = panelOutputs.map(po => figureSentence(
    figureNumber,
    figureViewName(po.output.figureType, input.view_name),
    input.invention_name,
    po.suffix,
  ))
  const sharedNumerals = mergedNumerals.map(m => `${m.numeral}-${m.label}`).join('，')
  const figureDescription = sharedNumerals === ''
    ? `${sentences.join('；')}。`
    : `${sentences.join('；')}；图中：${sharedNumerals}。`
  const warnings = panelOutputs.flatMap(po => po.output.warnings)
  if (context.targetOffice === 'cnipa') {
    warnings.push('中国申请建议每幅图使用一个整数图号；panels 的 FIG.1A/1B 是局部视图写法，提交前请评估是否拆成独立图号（本工具不自动拆分）')
  }
  const dxfPaths = panelOutputs.flatMap(po => po.output.dxfPaths ?? [])
  const checkedSvgs = panelOutputs.flatMap(po => po.output.checkedSvgs ?? [])
  warnings.push(...figureWordingWarnings(
    panelStructurals.flatMap(ps => collectFigureWording(ps.structural)),
    mergedNumerals.map(entry => entry.numeral),
  ))
  const caseDir = findMatterRoot(context.cwd)
  let indexed = false
  if ((input.persist_index ?? true) && deps.upsertIndex !== undefined) {
    indexed = true
    for (const po of panelOutputs) {
      // 任一面板写入失败即整体未索引；失败原因由 upsertFigureIndex 记进 warnings。
      if (!await upsertFigureIndex({
        upsertIndex: deps.upsertIndex,
        imagePath: po.output.path,
        analysis: indexAnalysis(po.output, style, input.figure_family),
        warnings,
        label: `面板 ${po.suffix} `,
        ...(caseDir === undefined ? {} : { caseDir }),
      })) {
        indexed = false
      }
    }
  }
  await registerFigureNumerals(deps.upsertNumerals, input.figure_family, { numeralMap: mergedNumerals, warnings })
  /* v8 ignore start -- panels is validated non-empty above, so the first panel always exists */
  return {
    path: panelOutputs[0]?.output.path ?? '',
    absolutePath: panelOutputs[0]?.output.absolutePath ?? '',
    format,
    engine,
    figureNumber,
    figureType: panelOutputs[0]?.output.figureType ?? 'unknown',
    figureDescription,
    numeralMap: mergedNumerals,
    components: panelOutputs.flatMap(po => po.output.components),
    connections: panelOutputs.flatMap(po => po.output.connections),
    warnings,
    indexed,
    ...(checkedSvgs.length === 0 ? {} : { checkedSvgs }),
    ...(dxfPaths.length === 0 ? {} : { dxfPaths }),
    panels: panelOutputs.map(po => ({
      suffix: po.suffix,
      path: po.output.path,
      absolutePath: po.output.absolutePath,
      figureType: po.output.figureType,
      ...(po.output.layout === undefined ? {} : { layout: po.output.layout }),
      ...(po.output.figureInputPath === undefined ? {} : { figureInputPath: po.output.figureInputPath }),
      ...(po.output.figureInputAbsolutePath === undefined
        ? {}
        : { figureInputAbsolutePath: po.output.figureInputAbsolutePath }),
      ...(po.output.figureInputSha256 === undefined ? {} : { figureInputSha256: po.output.figureInputSha256 }),
    })),
  }
  /* v8 ignore stop */
}
