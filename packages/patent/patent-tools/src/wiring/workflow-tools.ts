/**
 * 工作流运行、计划与复核类工具的注册。
 * @module @deepseek-ai/dsh-patent-tools/wiring/workflow-tools
 */

import type {} from '@deepseek-ai/dsh-user-approval'
import type { StageProvider } from '@deepseek-ai/dsh-patent-core'
import { createCheckerRuleEvaluator } from '@deepseek-ai/dsh-patent-rule'
import { defined } from '@deepseek-ai/dsh-value'
import { chemistryIndexStore } from '../chemistry/index-store.ts'
import { resolveManagedWorkflowScope } from '../managed-workflow.ts'
import { readStagePatterns, stageWritingSkills } from '../tool/internal/stage-writing-skills.ts'
import { toolCwdResolver } from '../tool/internal/cwd.ts'
import { createPatentEvalTool } from '../tool/patent-eval.ts'
import { createPatentAnalysisReportTool } from '../tool/patent-analysis-report.ts'
import { createClaimChartBuildTool } from '../tool/claim-chart-build.ts'
import { createTrizContradictionAnalysisTool } from '../tool/triz-contradiction-analysis.ts'
import { createPfieRelationReviewTool } from '../tool/pfie-relation-review.ts'
import { createPfieCoreSummaryTool } from '../tool/pfie-core-summary.ts'
import { createPfieExploreTool } from '../tool/pfie-explore.ts'
import { createRecordInsightConfirmationTool } from '../tool/record-insight-confirmation.ts'
import { createParseOfficeActionTool } from '../tool/parse-office-action.ts'
import { createDraftClaimsTool } from '../tool/draft-claims.ts'
import { createDraftSpecificationTool } from '../tool/draft-specification.ts'
import { createValidateSpecificationTool } from '../tool/validate-specification.ts'
import { createRuleCheckTool } from '../tool/rule-check.ts'
import { createClaimLintTool } from '../tool/claim-lint.ts'
import { createResponseDiffTool } from '../tool/response-diff.ts'
import { createReviewPatentApplicationTool } from '../tool/review-patent-application.ts'
import { createDomainCheckTool } from '../tool/domain-check.ts'
import { createRecognizeChemicalStructureTool } from '../tool/recognize-chemical-structure.ts'
import { createFlexiblePlanTool } from '../tool/patent-flexible-plan.ts'
import { createPatentWorkflowRunTool } from '../tool/patent-workflow-run.ts'
import { createPatentPlanTaskTool } from '../tool/patent-plan-task.ts'
import { createWorkbenchLinkPatentCaseTool } from '../tool/workbench-link-patent-case.ts'
import { createPatentWorkerValidateTool } from '../tool/patent-worker-validate.ts'
import { FIGURE_TOOL_PRODUCER } from './figure-support.ts'
import { PatentToolWiring } from './types.ts'

/**
 * Register the deterministic drafting tools, the workbench bridge, and the
 * workflow-run tools. They occupy one contiguous span of the tool list.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
export function registerWorkflowTools(wiring: PatentToolWiring): void {
  // Pure deterministic tools.
  wiring.ctx.tools.register(createPatentEvalTool())
  wiring.ctx.tools.register(createDraftClaimsTool())
  wiring.ctx.tools.register(createDraftSpecificationTool())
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
  if (wiring.config.pfieInsightConfirmationEnabled === true) {
    wiring.ctx.tools.register(createRecordInsightConfirmationTool({
      resolveCwd: toolCwdResolver(wiring.ctx),
      ...defined('workRoot', wiring.config.workbenchCaseRoot),
      allowCasePath: wiring.config.allowCasePath === true,
      ...defined('issuer', wiring.config.pfieInsightConfirmationIssuer),
      ...defined('approvalKey', wiring.config.pfieInsightConfirmationKey),
      approval: () => wiring.ctx.get('approval'),
    }))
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
    ...defined('insightConfirmationIssuer', wiring.config.pfieInsightConfirmationIssuer),
    ...defined('insightConfirmationKey', wiring.config.pfieInsightConfirmationKey),
    model: wiring.model,
    searchProvider,
    searchCoverage,
    writingSkillsForStage,
  }))
}
