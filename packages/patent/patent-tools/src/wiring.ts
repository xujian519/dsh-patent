/**
 * Registration of the patent tools on a Cordis context; `docs/tool-catalog.md`
 * is the authoritative tool list. `apply` in the package
 * entry delegates here; the exports in this module are the composition surface
 * that tools and tests build on directly.
 * @module @deepseek-ai/dsh-patent-tools/wiring
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { PatentKnowledge } from '@deepseek-ai/dsh-patent-knowledge'
import type {} from '@deepseek-ai/dsh-patent-case-policy'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
// Declaration merge only: makes ctx.get('approval') resolve to the approval service.
import type {} from '@deepseek-ai/dsh-user-approval'
import { createLlmModelPort, globalAtomRegistry, globalStageHandlerRegistry, registerBuiltinAtoms, validateWorkflowBudget, validateWorkflowManifest } from '@deepseek-ai/dsh-patent-core'
import type { Atom, FigureCapabilityProviders, PatentModelPort, StageHandler, StageProvider } from '@deepseek-ai/dsh-patent-core'
import {
  PATENT_FIGURE_CAPABILITIES_SERVICE,
  PATENT_FILING_MANAGED_SERVICE,
} from '@deepseek-ai/dsh-patent-capabilities'
import { builtinPatentManifests, SHIPPED_GUIDELINE_REVISION } from '@deepseek-ai/dsh-patent-workflow'
import { candidateRuleDirs, createCheckerRuleEvaluator } from '@deepseek-ai/dsh-patent-rule'
import type { GenerateOptions, LlmResolvedModelInfo, ModelModality, StreamChunk } from '@deepseek-ai/dsh-llm'
import { defined } from '@deepseek-ai/dsh-value'
import { chemistryIndexStore, DEFAULT_CHEMISTRY_INDEX_RELATIVE_PATH } from './chemistry/index-store.ts'
import { figureIndexStore, DEFAULT_FIGURE_INDEX_RELATIVE_PATH } from './figure/index-store.ts'
import { allocateNumerals, DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH, figureNumeralStore, loadNumerals, mergeNumerals } from './figure/numeral-store.ts'
import { createTwoStepAnalysisEngine } from './figure/analysis-engine.ts'
import { resolveImageInputModalities } from './figure/image-capability.ts'
import { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from './figure/graphviz-renderer.ts'
import { resolveConfiguredLeaderStyle, resolveConfiguredPaperGapMinMm, resolveToolFigureStyle } from './figure/style-io.ts'
import { DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS, exportWithInkscape, findInkscape, outlineSvgText } from './figure/inkscape-renderer.ts'
import type { ExportFigurePort, InkscapeOutlineOutcome, OutlineTextPort } from './figure/inkscape-renderer.ts'
import { pickRenderer } from './figure/render-selector.ts'
import { PatentToolError } from './error.ts'
import {
  createManagedApprovalVerifier,
  MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
  resolveManagedToolAccess,
  resolveManagedToolScope,
} from './managed-scope.ts'
import { createManagedFilingHost, figureCapabilityProviderOptions } from './managed-filing-host.ts'
import { createPatentRuleManagedGate } from './managed-rule-gate.ts'
import { resolveManagedWorkflowScope } from './managed-workflow.ts'
import { figureRoute, resolveModelRoute } from './model-route.ts'
import { readStagePatterns, stageWritingSkills } from './tool/internal/stage-writing-skills.ts'
import { toolCwdResolver } from './tool/internal/cwd.ts'
import { createPatentSearchTool } from './tool/patent-search.ts'
import { createPatentMetadataTool } from './tool/patent-metadata.ts'
import { createPatentLegalStatusTool } from './tool/patent-legal-status.ts'
import { createPatentCaseSearchTool } from './tool/patent-case-search.ts'
import { createPatentCaseAnchorsTool } from './tool/patent-case-anchors.ts'
import { createLawSearchTool } from './tool/law-search.ts'
import { createPatentCorpusStatusTool } from './tool/patent-corpus-status.ts'
import { createPatentWikiSearchTool, type PatentWikiSearchDeps } from './tool/patent-wiki-search.ts'
import { createPatentKgQueryTool, type KgAdapter } from './tool/patent-kg-query.ts'
import { createPatentEvalTool } from './tool/patent-eval.ts'
import { createPatentAnalysisReportTool } from './tool/patent-analysis-report.ts'
import { createClaimChartBuildTool } from './tool/claim-chart-build.ts'
import { createTrizContradictionAnalysisTool } from './tool/triz-contradiction-analysis.ts'
import { createPfieRelationReviewTool } from './tool/pfie-relation-review.ts'
import { createPfieCoreSummaryTool } from './tool/pfie-core-summary.ts'
import { createPfieExploreTool } from './tool/pfie-explore.ts'
import { createParseOfficeActionTool } from './tool/parse-office-action.ts'
import { createDraftClaimsTool } from './tool/draft-claims.ts'
import { createDraftSpecificationTool } from './tool/draft-specification.ts'
import { createValidateSpecificationTool } from './tool/validate-specification.ts'
import { createEvaluateEvidenceTool } from './tool/evaluate-evidence.ts'
import { createRuleCheckTool } from './tool/rule-check.ts'
import { createClaimLintTool } from './tool/claim-lint.ts'
import { createResponseDiffTool } from './tool/response-diff.ts'
import { createReviewPatentApplicationTool } from './tool/review-patent-application.ts'
import { createDomainCheckTool } from './tool/domain-check.ts'
import { createAnalyzePatentFigureTool } from './tool/analyze-patent-figure.ts'
import { createSearchPatentFigureTool } from './tool/search-patent-figure.ts'
import { createCheckPatentFigureConsistencyTool } from './tool/check-patent-figure-consistency.ts'
import { createCheckClaimFigureCoverageTool } from './tool/check-claim-figure-coverage.ts'
import { createComparePatentFigureAnalysisTool } from './tool/compare-patent-figure-analysis.ts'
import { createGeneratePatentFigureTool } from './tool/generate-patent-figure.ts'
import { createGenerateStructureFigureTool } from './tool/generate-structure-figure.ts'
import type { FigureTargetOffice, TargetOffice } from './figure/office-profile.ts'
import type { GenerateStructureFigureDeps } from './tool/generate-structure-figure.ts'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS, findFreeCadCmd, renderSectionGeometry, renderSectionHatch, renderStructureViews } from './figure/freecad-renderer.ts'
import type { SectionSourcePorts } from './figure/section-source.ts'
import { createAddPatentFigureReferencesTool } from './tool/add-patent-figure-references.ts'
import { createVerifyPatentFigureTool } from './tool/verify-patent-figure.ts'
import { createPreviewPatentFigureTool } from './tool/preview-patent-figure.ts'
import { createImportCadSourceTool } from './tool/import-cad-source.ts'
import { createRegisterCadComponentTool } from './tool/register-cad-component.ts'
import { createSaveCadBindingTableTool } from './tool/save-cad-binding-table.ts'
import { createResolveCadMappingTool } from './tool/resolve-cad-mapping.ts'
import { createPatentCadSourceFacade, type PatentCadSources } from './figure/cad-source-service.ts'
import { createRecordFigureReviewTool } from './tool/record-figure-review.ts'
import { createFigureCapabilityProviders } from './figure/capabilities.ts'
import { createAssemblePatentFiguresTool } from './tool/assemble-patent-figures.ts'
import { createBuildPdirFigureArtifactTool } from './tool/build-pdir-figure-artifact.ts'
import type { FigureDeploymentCapability } from './figure/capability-preflight.ts'
import { renderVizLayout } from './figure/viz-wasm-renderer.ts'
import { createMatterLogAppendTool } from './tool/matter-log-append.ts'
import { createPatentPdfDownloadTool, type RunEgo } from './tool/patent-pdf-download.ts'
import { createDownloadChannelRunner } from './tool/patent-pdf-download-channel.ts'
import { createPatsnapFallbackResolver } from './tool/patent-pdf-download-fallback.ts'
import { createRecognizeChemicalStructureTool } from './tool/recognize-chemical-structure.ts'
import { createFlexiblePlanTool } from './tool/patent-flexible-plan.ts'
import { createPatentWorkflowRunTool } from './tool/patent-workflow-run.ts'
import { createPatentPlanTaskTool } from './tool/patent-plan-task.ts'
import { createWorkbenchLinkPatentCaseTool } from './tool/workbench-link-patent-case.ts'
import { createPatentWorkerValidateTool } from './tool/patent-worker-validate.ts'
import { createKnowledgeNoteSaveTool } from './tool/knowledge-note-save.ts'
import { createNoteFileWriter } from './tool/knowledge-note-file-writer.ts'
import { slopGateAtom, SlopGateHandler } from './atoms/slop-gate.ts'
import { tightenAtom, TightenHandler } from './atoms/tighten.ts'
import { draftSpecificationAtom, DraftSpecificationHandler } from './atoms/draft-specification.ts'
import { figureAnalysisAtom, FigureAnalysisHandler } from './atoms/figure-analysis.ts'
import { figureConsistencyAtom, FigureConsistencyHandler } from './atoms/figure-consistency.ts'
import { specCheckAtom, SpecCheckHandler } from './atoms/spec-check.ts'
import { responseCheckAtom, ResponseCheckHandler } from './atoms/response-check.ts'
import { responseLedgerAtom, ResponseLedgerHandler } from './atoms/response-ledger.ts'
import { eligibilityAtom, EligibilityHandler } from './atoms/eligibility.ts'
import { legalGapsAtom, LegalGapsHandler } from './atoms/legal-gaps.ts'
import { admissibilityAtom, AdmissibilityHandler } from './atoms/admissibility.ts'


import { DEFAULT_WORKFLOW_LLM_STAGE_BUDGET, DEFAULT_WORKFLOW_STAGE_BUDGET } from './config.ts'
import type { Config } from './config.ts'
/**
 * 解析附图渲染预算：Config 覆盖优先，缺省取渲染器模块导出的默认值（默认值的唯一真源）。
 * @param config - 插件配置。
 * @returns dot 与 freecadcmd 的单次渲染超时（毫秒）。
 */
function resolveRenderBudgets(config: Config): {
  graphvizRenderTimeoutMs: number
  freecadRenderTimeoutMs: number
  inkscapeRenderTimeoutMs: number
} {
  return {
    graphvizRenderTimeoutMs: config.graphvizRenderTimeoutMs ?? DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS,
    freecadRenderTimeoutMs: config.freecadRenderTimeoutMs ?? DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
    inkscapeRenderTimeoutMs: config.inkscapeRenderTimeoutMs ?? DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS,
  }
}

/**
 * 拼版工具的部署默认法域。
 *
 * 拼版一定落在某个法域的幅面上，部署配置的 `none`（退出落版）在这里没有意义，
 * 按 cnipa 处理；未配置时同样取 cnipa。
 * @param office - 部署配置的目标法域。
 * @returns 拼版使用的目标法域。
 */
function resolveSheetOffice(office: FigureTargetOffice | undefined): TargetOffice {
  return office === undefined || office === 'none' ? 'cnipa' : office
}

/** 正式成文要求的完整 `patentFigureCapabilities` 提供方集合。 */
const FILING_PROVIDER_KEYS = [
  'verification',
  'artifacts',
  'approvals',
  'deliveries',
  'caseChecks',
  'filingPreflight',
  'filingReview',
] as const satisfies readonly (keyof FigureCapabilityProviders)[]

const FIGURE_TOOL_PRODUCER: CaseToolProducer = {
  id: 'patent-tools',
  version: '0.3.0',
  actorName: 'patent-tools',
}

/** Declare the tools whose managed implementations call the case policy before side effects. */
function registerManagedToolDeclarations(ctx: Context, names: readonly string[]): void {
  ctx.inject(['patentCasePolicy'], (scope) => {
    scope.effect(() => {
      const disposers = names.map(name => scope.patentCasePolicy.registerManagedTool(name))
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    }, 'patent-tools: managed tools')
  })
}

/** Declare pure deterministic tools that do not read or write case storage. */
function registerManagedPureComputeToolDeclarations(ctx: Context, names: readonly string[]): void {
  ctx.inject(['patentCasePolicy'], (scope) => {
    scope.effect(() => {
      const disposers = names.map(name => scope.patentCasePolicy.registerManagedPureComputeTool(name))
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    }, 'patent-tools: managed pure-compute tools')
  })
}

/**
 * 判断部署是否完整发布正式成文所需的能力提供方。
 * @param providers - `patentFigureCapabilities` 服务值。
 * @returns 全部七项提供方均存在时为 true。
 */
function publishesFilingProviders(providers: FigureCapabilityProviders | undefined): boolean {
  return providers !== undefined && FILING_PROVIDER_KEYS.every(key => providers[key] !== undefined)
}

/**
 * 能力预检读取的部署事实：只报告布尔可用性，不读取或输出密钥值。
 * 服务与提供方按调用惰性解析，晚挂载的审批服务或能力提供方也能被看到。
 * @param wiring - 组合点服务与配置。
 * @returns 每次调用返回当前部署能力快照的函数。
 */
function figureDeploymentCapability(wiring: PatentToolWiring): () => FigureDeploymentCapability {
  const signingIssuer = (wiring.config.figureApprovalIssuer ?? '').trim() !== ''
  const signingKey = (wiring.config.figureApprovalKey ?? '') !== ''
  return () => {
    const providers = wiring.ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE)
    return {
      approvalVerifier: providers?.approvals !== undefined,
      filingProviders: publishesFilingProviders(providers),
      signingIssuer,
      signingKey,
      approvalService: wiring.ctx.get('approval') !== undefined,
    }
  }
}

/**
 * 读取部署配置的字体文件并计算摘要；文件不可读时在插件加载期失败。
 * @param paths - `Config.figureFontFiles`。
 * @returns 字体族与完整 sha256 列表。
 * @throws PatentToolError 任一文件不可读时。
 */
function resolveFigureFontFiles(
  paths: readonly string[] | undefined,
): readonly { readonly family: string; readonly sha256: string }[] {
  if (paths === undefined) return []
  return paths.map((path) => {
    let bytes: Buffer
    try {
      bytes = readFileSync(path)
    } catch (error) {
      throw new PatentToolError(
        'setup_required',
        `字体文件不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFileSync 只以 Error 抛出 */ String(error)}`,
      )
    }
    return {
      family: basename(path, extname(path)),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  })
}

/** The harness llm streaming service, when mounted. */
function resolveLlm(ctx: Context): { stream: (o: GenerateOptions) => AsyncIterable<StreamChunk> } | undefined {
  return ctx.get('llm')
}

/**
 * Build a model port over the harness llm service for one resolved route.
 * @param llm - the llm service.
 * @param route - the provider/model route.
 * @param maxTokens - the configured cap, if any.
 * @returns the model port.
 */
function createRouteModelPort(
  llm: { stream: (o: GenerateOptions) => AsyncIterable<StreamChunk> },
  route: { provider: string; model: string },
  maxTokens: number | undefined,
): PatentModelPort {
  return createLlmModelPort(o => llm.stream(o), {
    provider: route.provider,
    model: route.model,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  })
}

/**
 * Build a ModelPort whose llm service and route are resolved on each call.
 * An explicit Config route stays fixed; the deployment-default route follows
 * the calling Agent's live selection and the current default.
 * @param ctx - plugin context.
 * @param config - plugin config.
 * @param fixedRoute - explicit Config route, or undefined for the deployment default.
 * @param sessionId - optional session identity for logged calls.
 * @returns a model port that fails loud while llm or the route is unavailable.
 */
function createLateModelPort(
  ctx: Context,
  config: Config,
  fixedRoute?: { provider: string; model: string },
  sessionId?: NonNullable<GenerateOptions['sessionId']>,
  fallbackRoute?: { provider: string; model: string },
): PatentModelPort {
  const routeOf = () => fixedRoute ?? resolveModelRoute(ctx, config)
  const port: PatentModelPort = {
    stream(request, signal) {
      const route = routeOf()
      const llm = resolveLlm(ctx)
      if (route === undefined || llm === undefined) {
        throw new PatentToolError('setup_required', '未配置 LLM provider/model（Config.provider/model 或部署默认路由不可用），无法执行 LLM 工具。', {})
      }
      return createLlmModelPort(o => llm.stream(o), {
        provider: route.provider,
        model: route.model,
        ...(config.maxTokens === undefined ? {} : { maxTokens: config.maxTokens }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }).stream(request, signal)
    },
    bindSession(id) { return createLateModelPort(ctx, config, fixedRoute, id, fallbackRoute) },
  }
  if (fixedRoute === undefined) {
    port.withRoute = route => createLateModelPort(ctx, config, route)
    Object.defineProperty(port, 'route', { enumerable: true, get: () => routeOf() ?? fallbackRoute })
  } else {
    port.route = fixedRoute
  }
  return port
}

/**
 * Build a ModelPort from Config + ctx.llm, resolving the llm service and
 * deployment-default route after load so activation order does not freeze them.
 * An explicit Config route stays fixed; the deployment-default route follows
 * the calling Agent's live selection and the current default.
 */
function buildModelPort(ctx: Context, config: Config): PatentModelPort {
  // Resolve once at load so a half-configured route fails before any tool runs.
  const initial = resolveModelRoute(ctx, config)
  const fixed = config.provider !== undefined && initial !== undefined ? initial : undefined
  return createLateModelPort(ctx, config, fixed, undefined, initial)
}

/**
 * Build the figure-model port the image analysis is sent on: same route the
 * image gate checks ({@link figureRoute}), so the gate verdict and the wire
 * route can never diverge. Undefined when the route or the llm service is
 * absent — the tool fails loud with setup guidance at execute.
 */
function buildFigureModelPort(ctx: Context, config: Config): PatentModelPort | undefined {
  const route = figureRoute(ctx, config)
  const llm = resolveLlm(ctx)
  if (route === undefined || llm === undefined) return undefined
  return createRouteModelPort(llm, route, config.maxTokens)
}

/**
 * Build the image-gate capability resolver from ctx.llm.
 * @param ctx - registrant context carrying the llm service.
 * @returns the resolver, or `undefined` when no llm capability source exists.
 */
export function buildImageGateResolver(
  ctx: Context,
): ((provider: string, model: string) => Promise<readonly ModelModality[] | undefined>) | undefined {
  const llm = ctx.get('llm') as { resolveModelInfo?: (provider: string, model: string) => Promise<LlmResolvedModelInfo> } | undefined
  const resolveModelInfo = llm?.resolveModelInfo
  if (resolveModelInfo === undefined) return undefined
  return (provider, model) => resolveImageInputModalities(resolveModelInfo.bind(llm), provider, model)
}

/**
 * Absolute workspace root published by the deployment on `ctx.sandboxPolicy`.
 * The service's own cwd fallback is a deployment choice (`workspaceRoot` in
 * cordis.yml). This package does not read `process.cwd()` when that value is absent.
 * @param ctx - registrant context.
 * @returns the absolute root, or `undefined` when the service did not publish one.
 * @throws PatentToolError `setup_required` when the published root is not absolute.
 */
function deploymentWorkspaceRoot(ctx: Context): string | undefined {
  // sandbox-policy is outside this package's project references, so the key stays a string.
  const key: string = 'sandboxPolicy'
  const policy = ctx.get(key) as { readonly workspaceRoot?: string } | undefined
  const root = policy?.workspaceRoot
  if (typeof root !== 'string' || root === '') return undefined
  if (!isAbsolute(root)) {
    throw new PatentToolError(
      'setup_required',
      '工作区根必须是绝对路径（sandboxPolicy.workspaceRoot）。不会改用进程目录。',
      { workspaceRoot: root },
    )
  }
  return root
}

/**
 * Resolve one patent output path.
 * An absolute Config value is used as given. A relative value, and the default
 * when Config omits the field, join the deployment workspace root.
 * @param configured - Config value, when the deployment set one.
 * @param relative - path used when Config omits the field.
 * @param root - absolute workspace root, when the deployment published one.
 * @param label - Config field name named in the load error.
 * @returns the absolute output path.
 * @throws PatentToolError `setup_required` when the path is not absolute and no workspace root is published.
 */
function resolveOutputPath(
  configured: string | undefined,
  relative: string,
  root: string | undefined,
  label: string,
): string {
  // 空白值按未配置处理：`resolve(root, '')` 会得到工作区根，把索引与产物写到
  // 根目录而不是各自的默认子目录。
  const value = configured?.trim() === '' ? undefined : configured
  if (value !== undefined && isAbsolute(value)) return value
  if (root === undefined) {
    throw new PatentToolError(
      'setup_required',
      `未配置 ${label} 的绝对路径，且部署没有工作区根（sandboxPolicy.workspaceRoot）。不会写入进程目录。`,
      { path: label },
    )
  }
  return resolve(root, value ?? relative)
}

export { DEFAULT_FIGURE_STYLE_DIR, loadFigureStyleLayers, resolveConfiguredFigureStyle, resolveConfiguredPaperGapMinMm, resolveFigureStyleDir } from './figure/style-io.ts'
export type { ConfiguredFigureStyleRequest, FigureStyleLoadOptions } from './figure/style-io.ts'

/** True when any of the five output paths still needs the deployment workspace root. */
function outputPathsNeedWorkspace(config: Config): boolean {
  const pending = [config.noteDir, config.figureIndexFile, config.figureNumeralsFile, config.chemistryIndexFile]
  if (config.figureOutputDir !== undefined) pending.push(config.figureOutputDir)
  return pending.some(value => value === undefined || !isAbsolute(value))
}

/** CJK 文本检测（决定平台字体）。 */
function hasCjk(labels: readonly string[]): boolean {
  return labels.some(label => /[\u3400-\u9fff]/.test(label))
}

/**
 * DOT 字体：Config.dotFont 覆盖；否则 CJK 时按平台候选，非 CJK 默认 Helvetica。
 * @param config - 插件配置。
 * @param labels - 图内可见文本。
 * @param platform - 平台（缺省 `process.platform`；测试可注入）。
 * @returns DOT 的 fontname。
 */
export function resolveDotFont(
  config: Config,
  labels: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  if (config.dotFont !== undefined && config.dotFont !== '') return config.dotFont
  if (!hasCjk(labels)) return 'Helvetica'
  switch (platform) {
    case 'darwin':
      return 'PingFang SC'
    case 'win32':
      return 'Microsoft YaHei'
    default:
      return 'Noto Sans CJK SC'
  }
}

/** Inputs for the patent PDF-download runner resolver. */
export type DownloadRunnerResolverOptions = {
  /** ego-browser batch runner (fail-loud stub when patent-data is not mounted). */
  runEgo: RunEgo
}

/**
 * Build the download-runner resolver for patent_pdf_download.
 *
 * The download channel always runs the wired ego runner. A backend probe used
 * to run once per download and discard its result; the caller already resolves
 * the ego channel from patent-data, so probing only added latency.
 * @param options - the ego runner.
 * @returns a resolver returning the ego runner.
 */
export function createDownloadRunnerResolver(options: DownloadRunnerResolverOptions): () => Promise<RunEgo> {
  return () => Promise.resolve(options.runEgo)
}

/**
 * 把本包自有的 atom/handler 注册包装为 Cordis effect：插件 dispose 时撤销本次注册。
 *
 * patent-core 的内置 atom 由 `registerBuiltinAtoms()` 全局共享，归属核心而非单个插件，
 * 不在本 effect 内撤销。
 * @param ctx - 插件上下文。
 * @param pairs - 本包注册的 atom 与 handler。
 */
function registerPackageAtoms(
  ctx: Context,
  pairs: readonly { atom: Atom; handler: StageHandler }[],
): void {
  ctx.effect(
    () => {
      const disposers = pairs.flatMap(({ atom, handler }) => [
        globalAtomRegistry.register(atom),
        globalStageHandlerRegistry.register(handler),
      ])
      return () => {
        for (const dispose of disposers.reverse()) dispose()
      }
    },
    'patent-tools: workflow atoms',
  )
}

/**
 * Services and paths resolved once for every tool group.
 * Tool registration order is the model-visible order, so each group owns one
 * contiguous span and the groups run in that same order.
 */
interface PatentToolWiring {
  ctx: Context
  config: Config
  model: PatentModelPort
  figureIndexFile: string
  figureNumeralsFile: string
  chemistryIndexFile: string
  figureOutputDir: string | undefined
  noteDir: string
  /** 部署工作区根；解析相对体例目录。 */
  workspaceRoot: string | undefined
  /**
   * 图工具的案卷工作根：`Config.workbenchCaseRoot`；未配置时按会话工作目录解析。
   * 不回退部署工作区根——打包应用里那是应用 profile，不是案卷所在目录。
   * 附图因此默认落到 `<案卷目录>/04-撰写/`。
   */
  caseWorkRoot: string | undefined
}

/**
 * Register search, metadata, legal-status, and knowledge tools.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
function registerKnowledgeTools(wiring: PatentToolWiring): void {
  // Search / metadata / legal status: default to the nuo engine (no service needed).
  // All three add the CNIPR channel as a second channel for what the nuo engine could
  // not answer (a failed or zero-hit search, a failed or not-found China publication
  // number, an unanswered legal status); the lookup is late-bound because patent-data
  // declares inject:['subprocess'] and therefore activates one dependency hop after this
  // tools-only consumer. The channel is undefined while the deployment leaves
  // patent-data's cniprEnabled off.
  wiring.ctx.tools.register(createPatentSearchTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))
  wiring.ctx.tools.register(createPatentMetadataTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))
  wiring.ctx.tools.register(createPatentLegalStatusTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))

  // Knowledge tools: resolve ctx.patentKnowledge at call time so a service that
  // activates after this plugin is still picked up; otherwise fail loud at execute.
  const knowledgeOf = () => wiring.ctx.get('patentKnowledge')
  const dbPathOf = () => knowledgeOf()?.paths.queryDbPath
  wiring.ctx.tools.register(createPatentCaseSearchTool({
    get search() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.caseLawSearch.bind(knowledge)
    },
    get dbPath() { return dbPathOf() },
    get corpusInfo() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.corpusInfo.bind(knowledge)
    },
  }))
  // patent_case_anchors only exists while patentKnowledge is mounted.
  wiring.ctx.inject(['patentKnowledge'], (scope) => {
    const knowledge = scope.get('patentKnowledge') as PatentKnowledge
    scope.tools.register(createPatentCaseAnchorsTool({
      search: query => knowledge.caseAnchorSearch(query),
    }))
  })
  // 规范原文检索：法规条文与《专利审查指南》全文同出一库（知识库 documents 的两类文档）。
  wiring.ctx.tools.register(createLawSearchTool({
    get searchLaw() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.legalSearch.bind(knowledge)
    },
    get searchGuideline() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.guidelineSearch.bind(knowledge)
    },
    get dbPath() { return dbPathOf() },
    get corpusInfo() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.corpusInfo.bind(knowledge)
    },
  }))
  wiring.ctx.tools.register(createPatentCorpusStatusTool({
    get corpusInfo() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.corpusInfo.bind(knowledge)
    },
    get dbPath() { return dbPathOf() },
  }))
  // The wiki corpus is a separate directory from knowledge.db: without it the
  // loader degrades to empty results, so wire the searcher only when the data
  // exists and let the tool report setup_required otherwise (same split as KG).
  const wikiDeps: PatentWikiSearchDeps = {
    get searchIn() {
      const knowledge = knowledgeOf()
      return knowledge !== undefined && existsSync(knowledge.paths.wikiDir)
        ? knowledge.wikiCardsIn.bind(knowledge)
        : undefined
    },
    get formatAsContext() {
      const knowledge = knowledgeOf()
      return knowledge !== undefined && existsSync(knowledge.paths.wikiDir)
        ? knowledge.wikiContext.bind(knowledge)
        : undefined
    },
    get wikiDir() { return knowledgeOf()?.paths.wikiDir },
  }
  wiring.ctx.tools.register(createPatentWikiSearchTool(wikiDeps))
  wiring.ctx.tools.register(createPatentKgQueryTool({
    get adapter() {
      const knowledge = knowledgeOf()
      if (knowledge === undefined || !existsSync(knowledge.paths.queryDbPath)) return undefined
      // The service owns the one read-only knowledge-graph handle and closes it when
      // its fiber unloads; the tool queries that handle, so no second store with
      // its own cache opens over the same database.
      return {
        getNode: id => knowledge.kgGetNode(id),
        searchRelevant: (query, options) => knowledge.kgSearch(query, options),
        getSimilarNodes: (id, limit) => knowledge.kgSimilarNodes(id, limit),
        getNeighbors: (id, relation, limit) => knowledge.kgNeighbors(id, relation, limit),
        listByType: (type, limit) => knowledge.kgListByType(type, limit),
      } satisfies KgAdapter
    },
    get dbPath() { return dbPathOf() },
  }))
}

/**
 * Register the deterministic drafting tools, the workbench bridge, and the
 * workflow-run tools. They occupy one contiguous span of the tool list.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
function registerWorkflowTools(wiring: PatentToolWiring): void {
  // Pure deterministic tools.
  wiring.ctx.tools.register(createPatentEvalTool())
  wiring.ctx.tools.register(createDraftClaimsTool())
  wiring.ctx.tools.register(createDraftSpecificationTool())
  // Audited tools read only inline inputs or global read-only indexes and never case storage or models.
  registerManagedPureComputeToolDeclarations(wiring.ctx, [
    'draft_claims',
    'draft_specification',
    'validate_specification',
    'claim_lint',
    'rule_check',
    'law_verify',
    'domain_check',
    'parse_office_action',
    'patent_worker_validate',
    'patent_eval',
    'patent_plan_task',
    'evaluate_evidence',
    'check_claim_figure_coverage',
    'check_patent_figure_consistency',
    'compare_patent_figure_analysis',
    'patent_case_search',
    'patent_case_anchors',
    'law_search',
    'patent_corpus_status',
    'patent_wiki_search',
    'patent_kg_query',
  ])
  wiring.ctx.tools.register(createValidateSpecificationTool())
  wiring.ctx.tools.register(createRuleCheckTool())
  wiring.ctx.tools.register(createClaimLintTool())
  wiring.ctx.tools.register(createResponseDiffTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.config.workbenchCaseRoot),
    allowCasePath: wiring.config.allowCasePath === true,
  }))
  wiring.ctx.tools.register(createReviewPatentApplicationTool({ resolveCwd: toolCwdResolver(wiring.ctx) }))
  wiring.ctx.tools.register(createDomainCheckTool())
  wiring.ctx.tools.register(createParseOfficeActionTool())
  wiring.ctx.tools.register(createPatentWorkerValidateTool())
  wiring.ctx.tools.register(createPatentPlanTaskTool())
  // Workbench case bridge: talk to the personal-workbench plugin's loopback
  // HTTP API. Base URL: explicit config wins; otherwise the in-process
  // webServer port (web profile); absent → the tool fails loud at execute.
  // The port is read late-bound: the webServer service may load after this
  // plugin, and this package's tsconfig does not reference the host-webserver
  // project, so no declaration merge is pulled in.
  wiring.ctx.tools.register(createWorkbenchLinkPatentCaseTool({
    ...(wiring.config.workbenchBaseUrl === undefined ? {} : { baseUrl: wiring.config.workbenchBaseUrl }),
    resolveBaseUrl: () => {
      const server = wiring.ctx.get('webServer') as { port: number } | undefined
      return server === undefined ? undefined : `http://127.0.0.1:${String(server.port)}`
    },
    caseRoot: wiring.config.workbenchCaseRoot ?? './patent-workspace',
  }))
  wiring.ctx.tools.register(createRecognizeChemicalStructureTool({
    // 识别引擎不可用（RDKit 未安装）时 usable 恒 false，该写入闭包不可达；
    // RDKit 接入并产出 usable 结果后移除 ignore（与 recognize 工具内注释呼应）。
    /* v8 ignore next -- dead until the chemistry engine produces a usable result. */
    upsertIndex: entry => chemistryIndexStore.upsert(wiring.chemistryIndexFile, entry),
  }))

  // LLM-consuming tools.
  wiring.ctx.tools.register(createPatentAnalysisReportTool({ model: wiring.model }))
  wiring.ctx.tools.register(createClaimChartBuildTool({
    model: wiring.model,
    // 证据源相对路径按部署的工作根解析；缺省时内核回落到进程 cwd，
    // 打包应用里那不是用户的案卷目录。
    ...defined('cwd', wiring.config.workbenchCaseRoot),
  }))
  wiring.ctx.tools.register(createTrizContradictionAnalysisTool({ model: wiring.model }))
  // PFIE 旁路能力默认关闭；显式开启后才进入模型可见工具面，不改变默认 manifest。
  if (wiring.config.pfieRelationReviewEnabled === true) {
    wiring.ctx.tools.register(createPfieRelationReviewTool({ model: wiring.model }))
  }
  if (wiring.config.pfieCoreSummaryEnabled === true) {
    wiring.ctx.tools.register(createPfieCoreSummaryTool({ model: wiring.model }))
  }
  if (wiring.config.pfieExplorationEnabled === true) {
    wiring.ctx.tools.register(createPfieExploreTool({ model: wiring.model }))
  }
  // ctx.jobs backs `run_in_background`: read lazily, because the job registry
  // may load after this plugin; absent means the tool fails loud on that flag.
  // 图模式的规则门评估器在组合点注入：规则语料随 patent-rule 发布，
  // patent-core 只保留端口与引擎。
  const writingSkillsForStage = (stageId: string): string | undefined =>
    stageWritingSkills(readStagePatterns(wiring.ctx.get('writingPatterns')), stageId)
  // Resolve the search function per run through ctx.patentData: the service owns
  // the nuo search provider factory, and patent-data activates one hop after this
  // plugin, so load time is too early to read it.
  const searchProvider = (): StageProvider['search'] | undefined =>
    wiring.ctx.get('patentData')?.createSearchProvider().search
  const searchCoverage = {
    ...(wiring.config.maxSearchRounds !== undefined ? { maxSearchRounds: wiring.config.maxSearchRounds } : {}),
    ...(wiring.config.coverageThreshold !== undefined ? { coverageThreshold: wiring.config.coverageThreshold } : {}),
    ...(wiring.config.maxResultsPerRound !== undefined
      ? { maxResultsPerRound: wiring.config.maxResultsPerRound }
      : {}),
  }
  wiring.ctx.tools.register(createPatentWorkflowRunTool({
    ...defined('workRoot', wiring.config.workbenchCaseRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    resolveCwd: toolCwdResolver(wiring.ctx),
    model: wiring.model,
    searchProvider,
    searchCoverage,
    jobs: () => wiring.ctx.get('jobs'),
    approval: () => wiring.ctx.get('approval'),
    approveStageGates: wiring.config.approveStageGates === true,
    ruleEvaluator: createCheckerRuleEvaluator(),
    writingSkillsForStage,
    workflow: () => wiring.ctx.get('patentWorkflow'),
    resolveManagedScope: (exec, input) => resolveManagedWorkflowScope(wiring.ctx, exec, {
      ...(input.graph === undefined ? {} : { graph: input.graph }),
      ...(input.manifestId === undefined ? {} : { manifestId: input.manifestId }),
      ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
      ...(input.draft_resource_id === undefined ? {} : { draftResourceId: input.draft_resource_id }),
      ...(input.draft_revision_id === undefined ? {} : { draftRevisionId: input.draft_revision_id }),
      request: input,
    }, FIGURE_TOOL_PRODUCER),
  }))
  wiring.ctx.tools.register(createFlexiblePlanTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    ...defined('workRoot', wiring.config.workbenchCaseRoot),
    allowCasePath: wiring.config.allowCasePath === true,
    approveStageGates: wiring.config.approveStageGates === true,
    approval: () => wiring.ctx.get('approval'),
    model: wiring.model,
    searchProvider,
    searchCoverage,
    writingSkillsForStage,
  }))
}

/**
 * Register figure tools. `evaluate_evidence` stays here so the model-visible
 * registration order is unchanged.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
function registerFigureTools(wiring: PatentToolWiring, cadSourceFacade?: PatentCadSources): void {
  if (wiring.config.cadSourcesEnabled === true) {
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
  wiring.ctx.tools.register(createAnalyzePatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    get imageModel() { return buildFigureModelPort(wiring.ctx, wiring.config) },
    get gateModel() { return figureRoute(wiring.ctx, wiring.config) },
    saveImage: async (input) => {
      const attachments = wiring.ctx.get('attachments')
      if (attachments === undefined) {
        throw new PatentToolError(
          'setup_required',
          '附件服务不可用（未挂载 dsh-attachment），无法把附图图片送入模型。',
          { tool: 'analyze_patent_figure' },
        )
      }
      return attachments.saveImage(input)
    },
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
  wiring.ctx.tools.register(createGeneratePatentFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    render: renderDot,
    resolveStyle: request => resolveToolFigureStyle({
      config: wiring.config,
      workspaceRoot: wiring.workspaceRoot,
      office: request.office,
      typeId: request.typeId,
    }, 'generate_patent_figure'),
    get outlineText() { return outlineTextOf() },
    get exportFigure() { return exportFigureOf() },
    get sectionSource() { return sectionSourceOf() },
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
    ...defined('failOnRenderFindings', wiring.config.figureFailOnRenderFindings),
    ...defined('minSheetFillRatio', wiring.config.figureMinSheetFillRatio),
    ...defined('minStrokeWidthMm', wiring.config.figureMinStrokeWidthMm),
    ...defined('minCharHeightMm', wiring.config.figureMinCharHeightMm),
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
    resolveManagedScope: (exec, args) => resolveManagedToolScope(wiring.ctx, exec, {
      action: 'figure.verify',
      caseId: args.case_id,
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
      request: args,
      producer: FIGURE_TOOL_PRODUCER,
    }),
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
    get exportFigure() { return exportFigureOf() },
    saveImage: async (input) => {
      const attachments = wiring.ctx.get('attachments')
      if (attachments === undefined) {
        throw new PatentToolError(
          'setup_required',
          '附件服务不可用（未挂载 dsh-attachment），无法把预览图片送入模型。',
          { tool: 'preview_patent_figure' },
        )
      }
      return attachments.saveImage(input)
    },
    get resolveImageInputModalities() { return buildImageGateResolver(wiring.ctx) },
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
    subprocess: subprocessOf,
    renderLayout: renderVizLayout,
    renderStructure: structureRender,
    mechanicalStructureEnabled: wiring.config.mechanicalStructureEnabled === true,
    mechanicalAssemblyEnabled: wiring.config.mechanicalAssemblyEnabled === true,
    mechanicalReady: (typeId) => {
      const enabled = typeId === 'mechanical.structure'
        ? wiring.config.mechanicalStructureEnabled === true
        : typeId === 'mechanical.assembly' && wiring.config.mechanicalAssemblyEnabled === true
      return enabled
        && subprocessOf() !== undefined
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
    resolveManagedScope: (exec, args) => resolveManagedToolScope(wiring.ctx, exec, {
      action: 'figure.review',
      caseId: args.case_id,
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
      request: args,
      producer: FIGURE_TOOL_PRODUCER,
    }),
  }))
  registerManagedToolDeclarations(wiring.ctx, [
    'verify_patent_figure',
    'record_figure_review',
    'save_patent_filing_draft',
    'build_patent_filing',
    'patent_workflow_run',
    'matter_log_append',
  ])
  // 附图集拼版：把已出图、尚未落版的图形按图号顺序拼成提交附件，并另出摘要附图。
  // 拼版一定落在某法域的幅面上，`none` 在这里没有意义，退回 cnipa。
  wiring.ctx.tools.register(createAssemblePatentFiguresTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    defaultOffice: resolveSheetOffice(wiring.config.figureTargetOffice),
    get exportFigure() { return exportFigureOf() },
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

  // Structure line-art figure: an independent tool parallel to generate_patent_figure,
  // projecting STEP/IGES/BREP models through the host FreeCAD (TechDraw) via
  // ctx.subprocess. CAD-isolated and off by default (Config.structureFigureEnabled);
  // when the gate is closed or freecadcmd is missing it fails loud with setup
  // guidance at execute — it never silently degrades to a schematic.
  // 注：返回对象字面量的 async 箭头不能直接作三元分支（TS 解析器缺陷），故已在上方
  // 提升为具名常量 structureNoSubprocess 与 structureRender（与正式 artifact 工具共用）。
  const structureViews = wiring.config.structureFigureViews
  wiring.ctx.tools.register(createGenerateStructureFigureTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    render: structureRender,
    resolveStyle: request => resolveToolFigureStyle({
      config: wiring.config,
      workspaceRoot: wiring.workspaceRoot,
      office: request.office,
      typeId: request.typeId,
    }, 'generate_structure_figure'),
    get outlineText() { return outlineTextOf() },
    ...defined('enabled', wiring.config.structureFigureEnabled),
    ...defined('outputDir', wiring.figureOutputDir),
    ...defined('workRoot', wiring.caseWorkRoot),
    upsertIndex: entry => figureIndexStore.upsert(wiring.figureIndexFile, entry),
    ...defined('defaultScale', wiring.config.structureFigureScale),
    ...defined('failOnRenderFindings', wiring.config.figureFailOnRenderFindings),
    ...defined('minSheetFillRatio', wiring.config.figureMinSheetFillRatio),
    ...defined('minStrokeWidthMm', wiring.config.figureMinStrokeWidthMm),
    ...defined('minCharHeightMm', wiring.config.figureMinCharHeightMm),
    ...defined('defaultViews', structureViews),
    ...defined('defaultHiddenLineStyle', wiring.config.figureHiddenLineStyle),
    ...defined('defaultAutoCenterlines', wiring.config.structureFigureAutoCenterlines),
    targetOffice: wiring.config.figureTargetOffice ?? 'cnipa',
  }))
}

/**
 * Register filing delivery tools: PDF download, knowledge notes, and the matter log.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
function registerFilingTools(wiring: PatentToolWiring): void {
  // PDF download: the runner resolves ctx.patentData per call, because
  // patent-data declares inject:['subprocess'] and therefore activates after
  // this plugin (which injects ['tools'] only) — reading the service here would
  // freeze it as undefined in the shipped ordering. The unified ego stack routes
  // the download to ego-browser only; browseros-neo / playwright / browser-use
  // stay out of the download path, and a host without a usable browser falls
  // back to a browser-free scrape of the CDN link.
  const runEgo = createDownloadChannelRunner(() => wiring.ctx.get('patentData'))
  // PatSnap 兜底同样按调用解析：通道由 patent-data 的 Config 决定是否启用，
  // 缺 Key 时 createPatsnapChannel() 抛错，工具把它记进 warnings 并保留首次失败。
  const resolveFallback = createPatsnapFallbackResolver(() => wiring.ctx.get('patentData'))
  wiring.ctx.tools.register(createPatentPdfDownloadTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    runEgo,
    resolveFallback,
    fetchImpl: globalThis.fetch,
    resolveRunner: createDownloadRunnerResolver({ runEgo }),
  }))

  // Notes land as files under the configured noteDir (default <cwd>/99-知识库):
  // no storage service dependency, works in headless and web compositions.
  wiring.ctx.tools.register(createKnowledgeNoteSaveTool({
    writeNote: createNoteFileWriter(wiring.noteDir),
  }))

  // 案卷留档的唯一写入口：未接管案件仍作为交付前置门禁门票；受管案件登记不可变事件并重建日志视图。
  wiring.ctx.tools.register(createMatterLogAppendTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    resolveManagedAccess: async (exec, args) => {
      const caseId = /^matter_[0-9a-f]{32}$/u.test(args.case_dir) ? args.case_dir : undefined
      return resolveManagedToolAccess(wiring.ctx, exec, {
        action: 'matter.log.append',
        ...(caseId === undefined ? {} : { caseId }),
        caseLevel: true,
        request: args,
        producer: FIGURE_TOOL_PRODUCER,
      })
    },
  }))
}

/**
 * Register the model-facing patent tools; the exact list is in `docs/tool-catalog.md`.
 * @param ctx - registrant context carrying the tool registry and optional services.
 * @param config - validated {@link Config}.
 */
export function registerPatentTools(ctx: Context, config: Config): void {
  // A manifest authored against another guideline revision would silently apply
  // stale law; fail the plugin load instead.
  // Validate a half-configured imageModel at load while the figure route itself
  // is resolved per call so a late llm service is still picked up.
  figureRoute(ctx, config)
  const guidelineRevision = config.guidelineRevision ?? SHIPPED_GUIDELINE_REVISION
  for (const manifest of builtinPatentManifests) {
    validateWorkflowManifest(manifest, { guidelineRevision })
  }
  // 内置原子（契约 + 运行时）注册进全局注册表；幂等。不注册则 atom-bearing
  // manifest 在 runWorkflow 的 fail-fast 处抛错，工作流工具全部不可用。
  registerBuiltinAtoms()
  // 标号表路径在原子注册前解析：figure-consistency 直接读这份作用域级权威源，
  // 不在状态里另存一份标号表。
  // 知识索引与标号表的缺省路径锚定部署工作区根；案卷工作根不继承它：
  // 未配置 workbenchCaseRoot 时 figure 工具按会话工作目录解析相对路径。
  const workspaceRoot = outputPathsNeedWorkspace(config) || config.workbenchCaseRoot === undefined
    ? deploymentWorkspaceRoot(ctx)
    : undefined
  const figureIndexFile = resolveOutputPath(config.figureIndexFile, DEFAULT_FIGURE_INDEX_RELATIVE_PATH, workspaceRoot, 'figureIndexFile')
  const figureNumeralsFile = resolveOutputPath(config.figureNumeralsFile, DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH, workspaceRoot, 'figureNumeralsFile')
  // slop-gate 依赖本包的 slop 引擎，tighten 依赖同一引擎的可见字符口径与
  // patent-core 的 LLM 骨架，spec-check 依赖本包的说明书校验器，
  // response-check 与 eligibility 复用 patent-rule 的规则资产，legal-gaps 汇总这些检查，
  // admissibility 复用 patent-deadline 的期限起算；均按依赖方向注册在 patent-core 内置之外。
  registerPackageAtoms(ctx, [
    { atom: slopGateAtom, handler: new SlopGateHandler() },
    { atom: tightenAtom, handler: new TightenHandler() },
    { atom: draftSpecificationAtom, handler: new DraftSpecificationHandler() },
    { atom: figureAnalysisAtom, handler: new FigureAnalysisHandler() },
    {
      atom: figureConsistencyAtom,
      handler: new FigureConsistencyHandler({
        enabled: config.figureConsistencyEnabled ?? true,
        loadTables: () => figureNumeralStore.load(figureNumeralsFile),
      }),
    },
    {
      atom: specCheckAtom,
      handler: new SpecCheckHandler({
        // 与 figure-consistency 读同一份标号表；spec-check 缺 numeral_table 时按作用域补入。
        loadNumeralTables: () => figureNumeralStore.load(figureNumeralsFile),
      }),
    },
    { atom: responseCheckAtom, handler: new ResponseCheckHandler() },
    { atom: responseLedgerAtom, handler: new ResponseLedgerHandler() },
    { atom: eligibilityAtom, handler: new EligibilityHandler() },
    { atom: legalGapsAtom, handler: new LegalGapsHandler() },
    { atom: admissibilityAtom, handler: new AdmissibilityHandler() },
  ])
  // Budgets are deployment configuration: a manifest that grows past them fails
  // the load instead of quietly multiplying model calls at run time.
  const budget = {
    maxStages: config.workflowStageBudget ?? DEFAULT_WORKFLOW_STAGE_BUDGET,
    maxLlmStages: config.workflowLlmStageBudget ?? DEFAULT_WORKFLOW_LLM_STAGE_BUDGET,
  }
  for (const manifest of builtinPatentManifests) {
    validateWorkflowBudget(manifest, budget, globalAtomRegistry)
  }
  const wiring: PatentToolWiring = {
    ctx,
    config,
    model: buildModelPort(ctx, config),
    figureIndexFile,
    figureNumeralsFile,
    chemistryIndexFile: resolveOutputPath(config.chemistryIndexFile, DEFAULT_CHEMISTRY_INDEX_RELATIVE_PATH, workspaceRoot, 'chemistryIndexFile'),
    figureOutputDir: config.figureOutputDir === undefined
      ? undefined
      : resolveOutputPath(config.figureOutputDir, config.figureOutputDir, workspaceRoot, 'figureOutputDir'),
    noteDir: resolveOutputPath(config.noteDir, '99-知识库', workspaceRoot, 'noteDir'),
    workspaceRoot,
    caseWorkRoot: config.workbenchCaseRoot,
  }
  registerKnowledgeTools(wiring)
  registerWorkflowTools(wiring)
  const cadSourceFacade = config.cadSourcesEnabled === true ? createPatentCadSourceFacade() : undefined
  registerFigureTools(wiring, cadSourceFacade)
  registerFilingTools(wiring)
  const providerOptions = figureCapabilityProviderOptions(config)
  // 成文复核能力：只有部署显式开启时才发布。发布值落在本插件的服务领域内，
  // 同领域的 patent-filing 才能按引用重算；根领域的成文不得降级为字段检查。
  if (config.provideFigureCapabilities) {
    ctx.provide(PATENT_FIGURE_CAPABILITIES_SERVICE, createFigureCapabilityProviders(providerOptions))
  }
  if (cadSourceFacade !== undefined) {
    ctx.effect(() => ctx.provide('patentCadSources', cadSourceFacade), 'patent-tools: CAD source facade')
  }
  ctx.provide(PATENT_FILING_MANAGED_SERVICE, createManagedFilingHost(ctx, FIGURE_TOOL_PRODUCER, providerOptions))
  ctx.provide('patentRuleManagedGate', createPatentRuleManagedGate(ctx))
}
