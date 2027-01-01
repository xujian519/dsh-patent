/**
 * 附图生成、分析、校验与 CAD 来源工具的注册。
 * @module @deepseek-ai/dsh-patent-tools/wiring/figure-tools
 */

import type {} from '@deepseek-ai/dsh-user-approval'
import { PATENT_FIGURE_CAPABILITIES_SERVICE } from '@deepseek-ai/dsh-patent-capabilities'
import { candidateRuleDirs } from '@deepseek-ai/dsh-patent-rule'
import { defined } from '@deepseek-ai/dsh-value'
import { figureIndexStore } from '../figure/index-store.ts'
import { allocateNumerals, loadNumerals, mergeNumerals } from '../figure/numeral-store.ts'
import { createTwoStepAnalysisEngine } from '../figure/analysis-engine.ts'
import {
  resolveConfiguredLeaderStyle,
  resolveConfiguredPaperGapMinMm,
  resolveToolFigureStyle,
} from '../figure/style-io.ts'
import { exportWithInkscape, findInkscape, outlineSvgText } from '../figure/inkscape-renderer.ts'
import type { ExportFigurePort, InkscapeOutlineOutcome, OutlineTextPort } from '../figure/inkscape-renderer.ts'
import type { ConfiguredFigureStyleRequest } from '../figure/style-io.ts'
import { pickRenderer } from '../figure/render-selector.ts'
import { PatentToolError } from '../error.ts'
import { createManagedApprovalVerifier } from '../managed-scope.ts'
import { parseRecordFigureRequest, parseVerifyFigureRequest } from '../managed-declarations.ts'
import { figureRoute } from '../model-route.ts'
import { toolCwdResolver } from '../tool/internal/cwd.ts'
import { createEvaluateEvidenceTool } from '../tool/evaluate-evidence.ts'
import { createAnalyzePatentFigureTool } from '../tool/analyze-patent-figure.ts'
import { createSearchPatentFigureTool } from '../tool/search-patent-figure.ts'
import { createCheckPatentFigureConsistencyTool } from '../tool/check-patent-figure-consistency.ts'
import { createCheckClaimFigureCoverageTool } from '../tool/check-claim-figure-coverage.ts'
import { createComparePatentFigureAnalysisTool } from '../tool/compare-patent-figure-analysis.ts'
import { createGeneratePatentFigureTool } from '../tool/generate-patent-figure.ts'
import { createDraftPatentFigureTool } from '../tool/draft-patent-figure.ts'
import { createFinalizePatentFigureTool } from '../tool/finalize-patent-figure.ts'
import { createGenerateStructureFigureTool } from '../tool/generate-structure-figure.ts'
import type { GenerateStructureFigureDeps } from '../tool/generate-structure-figure.ts'
import {
  findFreeCadCmd,
  renderSectionGeometry,
  renderSectionHatch,
  renderStructureViews,
} from '../figure/freecad-renderer.ts'
import type { SectionSourcePorts } from '../figure/section-source.ts'
import { createAddPatentFigureReferencesTool } from '../tool/add-patent-figure-references.ts'
import { createVerifyPatentFigureTool } from '../tool/verify-patent-figure.ts'
import { createPreviewPatentFigureTool } from '../tool/preview-patent-figure.ts'
import { createRenderCadBaseDrawingTool } from '../tool/render-cad-base-drawing.ts'
import { createImportCadSourceTool } from '../tool/import-cad-source.ts'
import { createRegisterCadComponentTool } from '../tool/register-cad-component.ts'
import { createSaveCadBindingTableTool } from '../tool/save-cad-binding-table.ts'
import { createResolveCadMappingTool } from '../tool/resolve-cad-mapping.ts'
import { type PatentCadSources } from '../figure/cad-source-service.ts'
import { createRecordFigureReviewTool } from '../tool/record-figure-review.ts'
import { createAssemblePatentFiguresTool } from '../tool/assemble-patent-figures.ts'
import { createBuildPdirFigureArtifactTool } from '../tool/build-pdir-figure-artifact.ts'
import { renderVizLayout } from '../figure/viz-wasm-renderer.ts'
import {
  resolveRenderBudgets,
  resolveSheetOffice,
  resolveParsedFigureScope,
  figureDeploymentCapability,
  resolveFigureFontFiles,
  resolveDotFont,
} from './figure-support.ts'
import { buildFigureModelPort, buildImageGateResolver } from './model-ports.ts'
import type { Config } from '../config.ts'
import { PatentToolWiring } from './types.ts'

/**
 * 读取附件服务；未挂载时按工具与用途 fail loud。
 * @param wiring - 组合点服务与配置。
 * @param tool - 报错的工具名。
 * @param purpose - 报错文案里的用途。
 * @returns 附件服务。
 */
function requireAttachments(wiring: PatentToolWiring, tool: string, purpose: string) {
  const attachments = wiring.ctx.get('attachments')
  if (attachments === undefined) {
    throw new PatentToolError(
      'setup_required',
      `附件服务不可用（未挂载 dsh-attachment），无法把${purpose}送入模型。`,
      { tool },
    )
  }
  return attachments
}

/**
 * 体例解析端口：按部署配置与工作区根解析，错误按工具归属。
 * @param wiring - 组合点服务与配置。
 * @param tool - 工具名，写入报错详情。
 * @returns 体例解析函数。
 */
function figureStyleResolver(wiring: PatentToolWiring, tool: 'generate_patent_figure' | 'generate_structure_figure' | 'draft_patent_figure') {
  return (request: Pick<ConfiguredFigureStyleRequest, 'office' | 'typeId'>) => resolveToolFigureStyle({
    config: wiring.config,
    workspaceRoot: wiring.workspaceRoot,
    office: request.office,
    typeId: request.typeId,
  }, tool)
}

/**
 * 生成类工具共用的渲染复核阈值：只带已配置项。
 * @param config - 插件配置。
 * @returns 阈值依赖。
 */
function figureRenderThresholds(config: Config) {
  return {
    ...defined('failOnRenderFindings', config.figureFailOnRenderFindings),
    ...defined('minSheetFillRatio', config.figureMinSheetFillRatio),
    ...defined('minStrokeWidthMm', config.figureMinStrokeWidthMm),
    ...defined('minCharHeightMm', config.figureMinCharHeightMm),
  }
}

/**
 * Register figure tools. Each group below registers in the order the tool
 * catalog lists them, so the model-visible registration order is unchanged.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 * @param cadSourceFacade - CAD source service the mapping tool reads per call.
 */
export function registerFigureTools(wiring: PatentToolWiring, cadSourceFacade?: PatentCadSources): void {
  registerCadSourceTools(wiring, cadSourceFacade)
  registerFigureAnalysisTools(wiring)
  const ports = figureRenderPorts(wiring)
  registerFigureGenerationTools(wiring, ports)
  registerFigureDeliveryTools(wiring, ports)
  registerStructureFigureTool(wiring, ports)
}

/**
 * CAD 来源工具：只有部署开启 CAD 来源时才注册。
 * @param wiring - 组合点服务与配置。
 * @param cadSourceFacade - CAD 来源服务。
 */
function registerCadSourceTools(wiring: PatentToolWiring, cadSourceFacade: PatentCadSources | undefined): void {
  if (wiring.config.cadSourcesEnabled !== true) return
  wiring.ctx.tools.register(createImportCadSourceTool(
    wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot },
  ))
  wiring.ctx.tools.register(createRegisterCadComponentTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
  }))
  wiring.ctx.tools.register(createSaveCadBindingTableTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
  }))
  wiring.ctx.tools.register(createResolveCadMappingTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
    getFacade: () => cadSourceFacade,
  }))
}

/**
 * 识图、证据与图面确定性校验工具。
 * @param wiring - 组合点服务与配置。
 */
function registerFigureAnalysisTools(wiring: PatentToolWiring): void {
  wiring.ctx.tools.register(createAnalyzePatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    get imageModel() { return buildFigureModelPort(wiring.ctx, wiring.config) },
    get gateModel() { return figureRoute(wiring.ctx, wiring.config) },
    saveImage: async input => requireAttachments(wiring, 'analyze_patent_figure', '附图图片').saveImage(input),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
    get resolveImageInputModalities() { return buildImageGateResolver(wiring.ctx) },
    upsertIndex: entry => figureIndexStore.upsert(wiring.figureIndexFile, entry),
    // 两步分析引擎在组合点按 Config 选择注入；缺省 single 由工具内部构造默认单步引擎。
    // 引擎按调用接收模型端口，故这里不需要（也不应）在组合点捕获模型。
    ...(wiring.config.figureAnalysisMode === 'two-step'
      ? { analysisEngine: createTwoStepAnalysisEngine() }
      : {}),
  }))

  // Evidence + rule-asset + figure-index + notes.
  wiring.ctx.tools.register(createEvaluateEvidenceTool({ ruleDirs: candidateRuleDirs() }))
  // Search figure index: analyze_patent_figure persists its results through
  // figureIndexStore.upsert into the configured figureIndexFile, which the
  // search tool loads on each call.
  wiring.ctx.tools.register(createSearchPatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    loadIndex: () => figureIndexStore.load(wiring.figureIndexFile),
  }))

  // 跨图一致性：对多张附图的分析结果做确定性校验（同一标记跨图同名、图号连续、
  // 权利要求引用齐全）。纯函数、无模型调用；电学符号与网表不在范围。
  wiring.ctx.tools.register(createCheckPatentFigureConsistencyTool())

  // 权项要素覆盖：核对权利要求的技术特征能否在图面指认到标号。纯函数、无模型调用；
  // 只验指认的标号真实存在，不判断该标号是否在语义上体现了该特征。
  wiring.ctx.tools.register(createCheckClaimFigureCoverageTool())

  // 图文比对：把出图时声明的标号清单与 analyze_patent_figure 的识别结果对齐，闭合
  // 「生成 → 识图 → 比对」。确定性比对，不调用模型；连接关系暂不比对。
  wiring.ctx.tools.register(createComparePatentFigureAnalysisTool())
}

/**
 * 附图渲染端口：按部署配置与宿主服务解析，供生成、交付与结构线稿工具共用。
 * @param wiring - 组合点服务与配置。
 * @returns 渲染、文字转路径、导出、剖切来源与结构投影端口。
 */
function figureRenderPorts(wiring: PatentToolWiring) {
  // Figure generation: default renderer is the bundled WASM engine (SVG with no
  // system dependency); PNG/PDF and figureRenderer="cli" go through the dot CLI
  // via ctx.subprocess, failing loud with install guidance when absent.
  const subprocessOf = () => wiring.ctx.get('subprocess')
  const renderBudgets = resolveRenderBudgets(wiring.config)
  const renderDot = pickRenderer(wiring.config.figureRenderer, {
    get subprocess() { return subprocessOf() },
    ...defined('graphvizExecutable', wiring.config.graphvizExecutable),
    graphvizRenderTimeoutMs: renderBudgets.graphvizRenderTimeoutMs,
  })
  // 文字转路径（Config.figureTextToPath）默认开启：SVG 的图面文字转成轮廓后不再依赖
  // 阅读器字体。缺省值只在本机探测到 Inkscape 时接线——没有 Inkscape 的部署照常出图，
  // 保留带 font-family 的 `<text>`；显式 true 时仍 fail loud（setup_required），不静默
  // 交出仍有字体依赖的图；显式 false 则完全不接线。
  const textToPath = wiring.config.figureTextToPath
  const inkscapeExecutable = findInkscape(wiring.config.inkscapeExecutable)
  const missingSubprocess = (): Promise<InkscapeOutlineOutcome> => Promise.resolve({
    ok: false as const,
    code: 'not_installed' as const,
    error: '文字转路径需要 subprocess 服务（宿主未挂载 @deepseek-ai/dsh-subprocess）。',
  })
  const outlinePort = (): OutlineTextPort => (spec) => {
    const subprocess = subprocessOf()
    return subprocess === undefined
      ? missingSubprocess()
      : outlineSvgText(subprocess, spec, {
        ...defined('executable', wiring.config.inkscapeExecutable),
        renderTimeoutMs: renderBudgets.inkscapeRenderTimeoutMs,
      })
  }
  const outlineTextOf = (): OutlineTextPort | undefined => {
    const enabled = textToPath === true
      || (textToPath === undefined && inkscapeExecutable !== undefined && subprocessOf() !== undefined)
    return enabled ? outlinePort() : undefined
  }
  const exportFigureOf = (): ExportFigurePort | undefined => {
    const subprocess = subprocessOf()
    const executable = findInkscape(wiring.config.inkscapeExecutable)
    return subprocess !== undefined && executable !== undefined
      ? spec => exportWithInkscape(subprocess, spec, {
        ...defined('executable', wiring.config.inkscapeExecutable),
        renderTimeoutMs: renderBudgets.inkscapeRenderTimeoutMs,
      })
      : undefined
  }
  const sectionSourceOf = (): SectionSourcePorts | undefined => {
    const subprocess = subprocessOf()
    return subprocess === undefined
      ? undefined
      : {
        sectionGeometry: spec => renderSectionGeometry(subprocess, spec, {
          ...defined('executable', wiring.config.freecadExecutable),
          renderTimeoutMs: renderBudgets.freecadRenderTimeoutMs,
        }),
        sectionHatch: spec => renderSectionHatch(subprocess, spec, {
          ...defined('executable', wiring.config.freecadExecutable),
          renderTimeoutMs: renderBudgets.freecadRenderTimeoutMs,
        }),
      }
  }
  // 结构线稿与装配图正式求解共用同一 FreeCAD 投影端口；是否启用由各自开关在
  // build_pdir_figure_artifact 的依赖里决定。
  // 注：返回对象字面量的 async 箭头不能直接作三元分支（TS 解析器缺陷），故已在此
  // 提升为具名常量 structureNoSubprocess 与 structureRender（与正式 artifact 工具共用）。
  const structureNoSubprocess: GenerateStructureFigureDeps['render'] = () => Promise.resolve({
    ok: false,
    code: 'not_installed',
    error: 'FreeCAD 投影需要 subprocess 服务（宿主未挂载），无法调用 FreeCAD。',
  })
  const structureRender: GenerateStructureFigureDeps['render'] = (spec) => {
    const subprocess = subprocessOf()
    return subprocess === undefined
      ? structureNoSubprocess(spec)
      : renderStructureViews(subprocess, spec, {
        ...defined('executable', wiring.config.freecadExecutable),
        renderTimeoutMs: renderBudgets.freecadRenderTimeoutMs,
      })
  }
  return { subprocessOf, renderDot, outlineTextOf, exportFigureOf, sectionSourceOf, structureRender }
}

/**
 * 出图与标号引用工具。
 * @param wiring - 组合点服务与配置。
 * @param ports - 附图渲染端口。
 */
function registerFigureGenerationTools(wiring: PatentToolWiring, ports: ReturnType<typeof figureRenderPorts>): void {
  wiring.ctx.tools.register(createGeneratePatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    render: ports.renderDot,
    resolveStyle: figureStyleResolver(wiring, 'generate_patent_figure'),
    get outlineText() { return ports.outlineTextOf() },
    get exportFigure() { return ports.exportFigureOf() },
    get sectionSource() { return ports.sectionSourceOf() },
    ...defined('outputDir', wiring.figureOutputDir),
    ...defined('workRoot', wiring.caseWorkRoot),
    upsertIndex: entry => figureIndexStore.upsert(wiring.figureIndexFile, entry),
    loadIndex: async () => (await figureIndexStore.load(wiring.figureIndexFile)).entries,
    loadNumerals: scope => loadNumerals(wiring.figureNumeralsFile, scope),
    upsertNumerals: async (scope, items) =>
      (await mergeNumerals(wiring.figureNumeralsFile, scope, items)).conflicts,
    allocateNumerals: (scope, requests, options) =>
      allocateNumerals(wiring.figureNumeralsFile, scope, requests, options),
    resolveFont: labels => resolveDotFont(wiring.config, labels),
    ...defined('requireCuttingMarks', wiring.config.figureRequireCuttingMarks),
    ...figureRenderThresholds(wiring.config),
    ...defined('figureFontMm', wiring.config.figureFontMm),
    ...defined('leaderClearanceMm', wiring.config.figureLeaderClearanceMm),
    ...defined('leaderLabelGapMm', wiring.config.figureLeaderLabelGapMm),
    ...defined('leaderLabelGapToleranceMm', wiring.config.figureLeaderLabelGapToleranceMm),
    ...defined('leaderPushStepMm', wiring.config.figureLeaderPushStepMm),
    ...defined('leaderPushLimitMm', wiring.config.figureLeaderPushLimitMm),
    ...defined('leaderGeometry', wiring.config.figureLeaderGeometry),
    ...defined('pageSize', wiring.config.figurePageSize),
    ...defined('orientation', wiring.config.figureOrientation),
    ...defined('dpi', wiring.config.figureDpi),
    ...defined('marginCm', wiring.config.figureMargin),
    targetOffice: wiring.config.figureTargetOffice ?? 'cnipa',
  }))
  wiring.ctx.tools.register(createDraftPatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.caseWorkRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    targetOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    resolveStyle: figureStyleResolver(wiring, 'draft_patent_figure'),
    get exportFigure() { return ports.exportFigureOf() },
    get ocs() {
      const subprocess = ports.subprocessOf()
      if (subprocess === undefined) return undefined
      return {
        subprocess,
        ...(wiring.config.openCadStudioExecutable === undefined ? {} : { executable: wiring.config.openCadStudioExecutable }),
        renderTimeoutMs: resolveRenderBudgets(wiring.config).openCadStudioRenderTimeoutMs,
      }
    },
    ...defined('figureFontMm', wiring.config.figureFontMm),
    ...defined('leaderClearanceMm', wiring.config.figureLeaderClearanceMm),
    ...defined('requireCuttingMarks', wiring.config.figureRequireCuttingMarks),
    ...defined('leaderLabelGapMm', wiring.config.figureLeaderLabelGapMm),
    ...defined('leaderLabelGapToleranceMm', wiring.config.figureLeaderLabelGapToleranceMm),
    ...defined('minFontMm', wiring.config.figureMinFontMm),
    ...defined('minStrokeWidthThresholdMm', wiring.config.figureMinStrokeWidthMm),
    ...defined('minCharHeightThresholdMm', wiring.config.figureMinCharHeightMm),
  }))
  wiring.ctx.tools.register(createFinalizePatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.caseWorkRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    targetOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    ...defined('minFontMm', wiring.config.figureMinFontMm),
    ...defined('leaderLabelGapMm', wiring.config.figureLeaderLabelGapMm),
    ...defined('leaderLabelGapToleranceMm', wiring.config.figureLeaderLabelGapToleranceMm),
    ...defined('minStrokeWidthThresholdMm', wiring.config.figureMinStrokeWidthMm),
    ...defined('minCharHeightThresholdMm', wiring.config.figureMinCharHeightMm),
    approval: () => wiring.ctx.get('approval'),
  }))
  wiring.ctx.tools.register(createAddPatentFigureReferencesTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
    loadNumerals: scope => loadNumerals(wiring.figureNumeralsFile, scope),
    upsertNumerals: async (scope, items) =>
      (await mergeNumerals(wiring.figureNumeralsFile, scope, items)).conflicts,
    resolveFont: labels => resolveDotFont(wiring.config, labels),
    targetOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    resolveLeaderStyle: office => resolveConfiguredLeaderStyle({
      config: wiring.config,
      workspaceRoot: wiring.workspaceRoot,
      office,
    }),
    ...defined('leaderClearanceMm', wiring.config.figureLeaderClearanceMm),
    ...defined('leaderLabelGapMm', wiring.config.figureLeaderLabelGapMm),
    ...defined('leaderPushStepMm', wiring.config.figureLeaderPushStepMm),
    ...defined('leaderPushLimitMm', wiring.config.figureLeaderPushLimitMm),
    ...defined('leaderGeometry', wiring.config.figureLeaderGeometry),
  }))
}

/**
 * 交付前自检、预览、正式 artifact、附图审批与拼版工具。
 * @param wiring - 组合点服务与配置。
 * @param ports - 附图渲染端口。
 */
function registerFigureDeliveryTools(wiring: PatentToolWiring, ports: ReturnType<typeof figureRenderPorts>): void {
  // 渲染复核:量测已生成的 SVG 附图(标号是否被线条贯穿、点划线是否被实线覆盖、相邻
  // 零件剖面线是否可区分、内容是否越出画布)。生成后的自动复核在生成工具内部完成,
  // 本工具供已交付/外部生成的 SVG 做交付前自检。
  wiring.ctx.tools.register(createVerifyPatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.config.figureMinFontMm === undefined ? {} : { minFontMm: wiring.config.figureMinFontMm }),
    ...defined('labelGapMm', wiring.config.figureLeaderLabelGapMm),
    ...defined('labelGapToleranceMm', wiring.config.figureLeaderLabelGapToleranceMm),
    ...defined('workRoot', wiring.caseWorkRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    approvals: () => wiring.ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE)?.approvals,
    resolveManagedScope: (exec, args) => resolveParsedFigureScope(wiring.ctx, exec, parseVerifyFigureRequest(args), args),
    approvalsForScope: scope => createManagedApprovalVerifier(scope, {
      issuer: wiring.config.figureApprovalIssuer,
      signingKey: wiring.config.figureApprovalKey,
    }),
  }))
  // 预览闭环：把已生成/已交付的 SVG 经既有 Inkscape 导出端口栅格化为预览 PNG；
  // 当前会话模型声明图片输入时附带图片内容块，否则降级为路径与查看指引。
  wiring.ctx.tools.register(createPreviewPatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
    get exportFigure() { return ports.exportFigureOf() },
    saveImage: async input => requireAttachments(wiring, 'preview_patent_figure', '预览图片').saveImage(input),
    get resolveImageInputModalities() { return buildImageGateResolver(wiring.ctx) },
  }))
  // 客户 DWG/DXF 底图出图：经 OpenCADStudio --serve 渲染为说明书附图页面（黑白、外扩窗口留白、
  // SVG 文字转曲），后置校验不过即失败；OpenCADStudio/subprocess 缺失时按 setup_required 提示。
  wiring.ctx.tools.register(createRenderCadBaseDrawingTool({
    ...(wiring.config.cadBaseDrawingEnabled === undefined ? {} : { enabled: wiring.config.cadBaseDrawingEnabled }),
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...(wiring.workspaceRoot === undefined ? {} : { workspaceRoot: wiring.workspaceRoot }),
    ...(wiring.config.openCadStudioExecutable === undefined ? {} : { executable: wiring.config.openCadStudioExecutable }),
    renderTimeoutMs: resolveRenderBudgets(wiring.config).openCadStudioRenderTimeoutMs,
    plotConfig: {
      ...(wiring.config.cadBaseDrawingPaper === undefined ? {} : { paper: wiring.config.cadBaseDrawingPaper }),
      ...(wiring.config.cadBaseDrawingPlotStyle === undefined ? {} : { plotStyle: wiring.config.cadBaseDrawingPlotStyle }),
      ...(wiring.config.cadBaseDrawingWindowPaddingRatio === undefined
        ? {}
        : { windowPaddingRatio: wiring.config.cadBaseDrawingWindowPaddingRatio }),
    },
    subprocess: () => ports.subprocessOf(),
  }))
  // 正式 artifact：从生成侧规范化输入编译 PDIR-S，挂回说明书证据，经 Solver 出 PDIR-G
  // 并只从 PDIR-G 序列化 SVG；语义审批覆盖完整 PDIR-S 后才写内容寻址制品。
  wiring.ctx.tools.register(createBuildPdirFigureArtifactTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.caseWorkRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    ...defined('outputDir', wiring.figureOutputDir),
    ...defined('workspaceRoot', wiring.workspaceRoot),
    targetOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    config: wiring.config,
    fontFiles: resolveFigureFontFiles(wiring.config.figureFontFiles),
    approvals: () => wiring.ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE)?.approvals,
    deployment: figureDeploymentCapability(wiring),
    subprocess: ports.subprocessOf,
    renderLayout: renderVizLayout,
    renderStructure: ports.structureRender,
    mechanicalStructureEnabled: wiring.config.mechanicalStructureEnabled === true,
    mechanicalAssemblyEnabled: wiring.config.mechanicalAssemblyEnabled === true,
    mechanicalReady: (typeId) => {
      const enabled = typeId === 'mechanical.structure'
        ? wiring.config.mechanicalStructureEnabled === true
        : typeId === 'mechanical.assembly' && wiring.config.mechanicalAssemblyEnabled === true
      return enabled
        && ports.subprocessOf() !== undefined
        && findFreeCadCmd(wiring.config.freecadExecutable) !== undefined
    },
  }))
  // 附图审批：唯一能签发 receipt 的模型面入口；签发方来自部署配置，审批来自宿主服务。
  wiring.ctx.tools.register(createRecordFigureReviewTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.caseWorkRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    ...defined('issuer', wiring.config.figureApprovalIssuer),
    ...defined('approvalKey', wiring.config.figureApprovalKey),
    ...defined('waiverIssuer', wiring.config.figureWaiverApprovalIssuer),
    ...defined('waiverApprovalKey', wiring.config.figureWaiverApprovalKey),
    approval: () => wiring.ctx.get('approval'),
    resolveManagedScope: (exec, args) => resolveParsedFigureScope(wiring.ctx, exec, parseRecordFigureRequest(args), args),
  }))
  // 附图集拼版：把已出图、尚未落版的图形按图号顺序拼成提交附件，并另出摘要附图。
  // 拼版一定落在某法域的幅面上，`none` 在这里没有意义，退回 cnipa。
  wiring.ctx.tools.register(createAssemblePatentFiguresTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    defaultOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    get exportFigure() { return ports.exportFigureOf() },
    ...defined('defaultOutputDir', wiring.figureOutputDir),
    ...defined('minCharHeightMm', wiring.config.figureMinCharHeightMm),
    ...defined('figureAssembleGate', wiring.config.figureAssembleGate),
    figureCapabilities: () => wiring.ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE),
    ...(wiring.workspaceRoot === undefined ? {} : { workRoot: wiring.workspaceRoot }),
    // 所级 leader.paperGapMinMm 由体例文件提供；拼版时按目标法域解析，缺省不判定。
    resolvePaperGapMinMm: office => resolveConfiguredPaperGapMinMm({
      config: wiring.config,
      workspaceRoot: wiring.workspaceRoot,
      office,
    }),
  }))
}

/**
 * Structure line-art figure: an independent tool parallel to generate_patent_figure,
 * projecting STEP/IGES/BREP models through the host FreeCAD (TechDraw) via
 * ctx.subprocess. CAD-isolated and off by default (Config.structureFigureEnabled);
 * when the gate is closed or freecadcmd is missing it fails loud with setup
 * guidance at execute — it never silently degrades to a schematic.
 * @param wiring - 组合点服务与配置。
 * @param ports - 附图渲染端口。
 */
function registerStructureFigureTool(wiring: PatentToolWiring, ports: ReturnType<typeof figureRenderPorts>): void {
  const structureViews = wiring.config.structureFigureViews
  wiring.ctx.tools.register(createGenerateStructureFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    render: ports.structureRender,
    resolveStyle: figureStyleResolver(wiring, 'generate_structure_figure'),
    get outlineText() { return ports.outlineTextOf() },
    ...defined('enabled', wiring.config.structureFigureEnabled),
    ...defined('outputDir', wiring.figureOutputDir),
    ...defined('workRoot', wiring.caseWorkRoot),
    upsertIndex: entry => figureIndexStore.upsert(wiring.figureIndexFile, entry),
    ...defined('defaultScale', wiring.config.structureFigureScale),
    ...figureRenderThresholds(wiring.config),
    ...defined('defaultViews', structureViews),
    ...defined('defaultHiddenLineStyle', wiring.config.figureHiddenLineStyle),
    ...defined('defaultAutoCenterlines', wiring.config.structureFigureAutoCenterlines),
    targetOffice: wiring.config.figureTargetOffice ?? 'cnipa',
  }))
}
