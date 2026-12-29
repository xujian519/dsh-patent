/**
 * Registration of the patent tools on a Cordis context; `docs/tool-catalog.md`
 * is the authoritative tool list. `apply` in the package
 * entry delegates here; the exports in this module are the composition surface
 * that tools and tests build on directly. Each capability domain registers its
 * own tools from `./wiring/`; this module validates the manifests, builds the
 * shared wiring context and calls them in order.
 * @module @deepseek-ai/dsh-patent-tools/wiring
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  globalAtomRegistry,
  registerBuiltinAtoms,
  validateWorkflowBudget,
  validateWorkflowManifest,
} from '@deepseek-ai/dsh-patent-core'
import { PATENT_FIGURE_CAPABILITIES_SERVICE, PATENT_FILING_MANAGED_SERVICE } from '@deepseek-ai/dsh-patent-capabilities'
import { builtinPatentManifests, SHIPPED_GUIDELINE_REVISION } from '@deepseek-ai/dsh-patent-workflow'
import { DEFAULT_CHEMISTRY_INDEX_RELATIVE_PATH } from './chemistry/index-store.ts'
import { DEFAULT_FIGURE_INDEX_RELATIVE_PATH } from './figure/index-store.ts'
import { DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH, figureNumeralStore } from './figure/numeral-store.ts'
import { createManagedFilingHost, figureCapabilityProviderOptions } from './managed-filing-host.ts'
import { registerPatentToolManagedDeclarations } from './managed-declarations.ts'
import { createPatentRuleManagedGate } from './managed-rule-gate.ts'
import { figureRoute } from './model-route.ts'
import { createPatentCadSourceFacade } from './figure/cad-source-service.ts'
import { createFigureCapabilityProviders } from './figure/capabilities.ts'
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
import { registerPackageAtoms } from './wiring/atoms.ts'
import { FIGURE_TOOL_PRODUCER } from './wiring/figure-support.ts'
import { registerFigureTools } from './wiring/figure-tools.ts'
import { registerFilingTools } from './wiring/filing-tools.ts'
import { registerKnowledgeTools } from './wiring/knowledge-tools.ts'
import { buildModelPort } from './wiring/model-ports.ts'
import { deploymentWorkspaceRoot, resolveOutputPath, outputPathsNeedWorkspace } from './wiring/paths.ts'
import { PatentToolWiring } from './wiring/types.ts'
import { registerWorkflowTools } from './wiring/workflow-tools.ts'

export { DEFAULT_FIGURE_STYLE_DIR, loadFigureStyleLayers, resolveConfiguredFigureStyle, resolveConfiguredPaperGapMinMm, resolveFigureStyleDir } from './figure/style-io.ts'
export type { ConfiguredFigureStyleRequest, FigureStyleLoadOptions } from './figure/style-io.ts'
export { buildImageGateResolver } from './wiring/model-ports.ts'
export { resolveDotFont } from './wiring/figure-support.ts'
export { createDownloadRunnerResolver } from './wiring/download-runner.ts'
export type { DownloadRunnerResolverOptions } from './wiring/download-runner.ts'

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
  registerPatentToolManagedDeclarations(ctx, config)
}
