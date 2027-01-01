/**
 * `finalize_patent_figure` tool：草稿定稿入口（draft 证据路线）。
 *
 * 冻结当前草稿修订号并产出不可变冻结页：把冻结页写成 legacy v1 载体制品、写版本 2
 * 验收记录（`evidenceGrade: 'draft'`，含渲染复核、交付复核、形式合规与案级检查）
 * 并写入案卷内容寻址存储，随后把草稿状态置为 `finalized` 并记冻结摘要。定稿页由
 * draft 证据等级直接进入正式交付：之后由 `record_figure_review(figure-delivery)` 签发
 * 交付审批 receipt，再用返回的 `acceptance_ref` 调 `build_patent_filing`。
 *
 * 定稿准入口径：智能体自主定稿要求草稿 findings 的 `error` 级为 0；有 `error` 级发现时，
 * 只有代理人经宿主审批服务放行（`allowed-once`）才能带发现定稿，未通过项写入冻结记录。
 * 定稿后再修改经 `draft_patent_figure` 传当前 `expected_revision` 重开为新修订号。
 * @module @deepseek-ai/dsh-patent-tools/tool/finalize-patent-figure
 */

import { readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, PatentType } from '@deepseek-ai/dsh-patent-core'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { FigureAcceptanceRecordError } from '../figure/acceptance.ts'
import { clearanceMmForFigure } from '../figure/render-check.ts'
import { buildDraftPageEvidence, evaluateDraftDelivery } from '../figure/draft-delivery.ts'
import type { DraftComplianceFacts } from '../figure/draft-evidence.ts'
import { finalizeFigureDraft } from '../figure/draft.ts'
import type { FigureDraft, FigureDraftRenderOptions } from '../figure/draft.ts'
import { figureDraftPath, publishFigureDraft } from '../figure/draft-store.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import type { ApprovalFace } from './internal/approval-gate.ts'
import { callCwd } from './internal/cwd.ts'
import type { ToolCwdResolver } from './internal/cwd.ts'
import { draftVectorLegacyType } from './draft-render.ts'
import { mapFigureDraftError, readFigureDraftForTool, requireFigureNumber, resolveFigureDraftCaseDir } from './internal/draft-tool.ts'

const TOOL = 'finalize_patent_figure'

/** 案件级验收文件引用格式。 */
const ACCEPTANCE_REF_PATTERN = /^figure_acceptance@[0-9a-f]{64}$/u

const DESCRIPTION = [
  '把附图草稿定稿：冻结当前修订号并产出不可变冻结页，同时生成 draft 证据等级的交付证据（legacy 载体制品 + 版本 2 验收记录，含渲染复核、交付复核、形式合规与案级检查），写入案卷内容寻址存储，返回 acceptance_ref、artifact_ref、artifact_digest、semantic_digest 与 delivered_svg_sha256；草稿状态置为 finalized。',
  '',
  '定稿后交付流程：由代理人调用 record_figure_review(scope=figure-delivery, artifact_digest, semantic_digest, delivered_svg_sha256, acceptance_ref) 签发交付审批 receipt（返回新的 acceptance_ref），再以该 acceptance_ref 调 build_patent_filing 进入正式交付（draft 证据等级直接放行，不要求先升级 PDIR）。需要完整 PDIR 证据链时仍可另行走 build_pdir_figure_artifact。',
  '',
  '定稿准入：草稿 findings 的 error 级为 0 时智能体可直接定稿；存在 error 级发现时必须由代理人经宿主审批服务确认后才允许带发现定稿（输出 approved_with_errors=true），否则按 permission_denied 拒绝。expected_revision 必须等于当前修订号（过期按 file_stale_version 拒绝）；已定稿草稿再次定稿按 file_conflict 拒绝，请先用 draft_patent_figure 传当前 expected_revision 重开新修订号。可传 parent_acceptance_ref 把本图合并进既有案件级验收文件。',
].join('\n')

/** 定稿工具注入依赖。 */
export type FinalizePatentFigureDeps = {
  /** 工作目录基准。 */
  readonly cwd?: string
  /** 会话目录解析器。 */
  readonly resolveCwd?: ToolCwdResolver
  /** 部署的案卷工作根（`workbenchCaseRoot`）。 */
  readonly workRoot?: string
  /** 案号允许路径形式。 */
  readonly allowCasePath?: boolean
  /** 目标法域，缺省 cnipa。 */
  readonly targetOffice?: TargetOffice
  /** 渲染复核的字高下限（毫米，Config.figureMinFontMm）；缺省不判该判据。 */
  readonly minFontMm?: number
  /** 渲染复核的标号净距目标（毫米，Config.figureLeaderLabelGapMm）；缺省不判。 */
  readonly leaderLabelGapMm?: number
  /** 渲染复核的标号净距容差（毫米，Config.figureLeaderLabelGapToleranceMm）；缺省用工具默认。 */
  readonly leaderLabelGapToleranceMm?: number
  /** 形式合规的部署线宽内控下限（毫米，Config.figureMinStrokeWidthMm）；缺省不判线宽。 */
  readonly minStrokeWidthThresholdMm?: number
  /** 形式合规的部署字高内控下限（毫米，Config.figureMinCharHeightMm）；缺省只按法域档案判定。 */
  readonly minCharHeightThresholdMm?: number
  /** 宿主审批服务（仅在有 error 级发现、需要代理人放行时使用）。 */
  readonly approval?: () => ApprovalFace | undefined
}

/**
 * 有 error 级发现时向宿主审批服务请求代理人放行。
 * @param deps - 工具依赖（含审批服务访问器）。
 * @param exec - 本次工具执行上下文。
 * @param draft - 待定稿草稿。
 * @param errorCount - error 级发现数量。
 * @param firstMessage - 第一条 error 级发现说明。
 * @throws PatentToolError 无审批服务、无调用 agent，或审批未放行时（`permission_denied`）。
 */
async function requireHumanOverride(
  deps: FinalizePatentFigureDeps,
  exec: ToolRunContext,
  draft: FigureDraft,
  errorCount: number,
  firstMessage: string,
): Promise<void> {
  const approval = deps.approval?.()
  if (approval === undefined) {
    throw new PatentToolError(
      'permission_denied',
      `草稿（图 ${String(draft.figureNumber)} 修订号 ${String(draft.revision)}）有 ${String(errorCount)} 项 error 级发现（如：${firstMessage}）：智能体自主定稿要求 error 级为 0；如需带发现定稿，需由代理人经宿主审批服务确认`,
      { tool: TOOL },
    )
  }
  const agent = exec.agent
  if (agent === undefined) {
    throw new PatentToolError(
      'permission_required',
      '带 error 级发现定稿需要代理人在本回合内经审批服务确认，但当前调用没有可归属的 agent。',
      { tool: TOOL },
    )
  }
  let outcome: ApprovalOutcome
  try {
    outcome = await approval.request({
      agent,
      toolName: TOOL,
      callId: exec.callId,
      reason: `附图草稿（图 ${String(draft.figureNumber)}，修订号 ${String(draft.revision)}）有 ${String(errorCount)} 项 error 级发现（首条：${firstMessage}）。是否允许代理人确认后带这些发现定稿？`,
      signal: exec.signal,
    })
  } catch (error) {
    if (exec.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new PatentToolError(
      'permission_denied',
      `定稿审批无法取得结论（${errorMessage(error)}），按拒绝处理：${String(errorCount)} 项 error 级发现未获放行。`,
      { tool: TOOL },
    )
  }
  if (outcome === 'cancelled') {
    throw new PatentToolError(
      'permission_cancelled',
      `定稿审批被取消：草稿有 ${String(errorCount)} 项 error 级发现未获放行。`,
      { tool: TOOL },
    )
  }
  if (outcome === 'unavailable') {
    throw new PatentToolError(
      'setup_required',
      `定稿审批服务不可用：草稿有 ${String(errorCount)} 项 error 级发现，需由代理人确认后定稿。`,
      { tool: TOOL },
    )
  }
  if (outcome !== 'allowed-once') {
    throw new PatentToolError(
      'permission_denied',
      `定稿审批未放行（结论 ${outcome}）：草稿有 ${String(errorCount)} 项 error 级发现，智能体自主定稿要求 error 级为 0。`,
      { tool: TOOL },
    )
  }
}

/**
 * Build the `finalize_patent_figure` tool over the injected case-directory and approval seams.
 * @param deps - working directory/root, target office and approval accessor.
 * @returns a registry-ready tool definition.
 */
export function createFinalizePatentFigureTool(deps: FinalizePatentFigureDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: DESCRIPTION,
    parameters: {
      case_id: { type: 'string', required: true, description: '案号（与部署工作根配合解析案卷目录）' },
      figure_number: { type: 'integer', required: true, description: '图号，从 1 起' },
      expected_revision: { type: 'integer', required: true, description: '基线修订号（上次 draft_patent_figure 返回的 revision）；与当前修订号不一致按 file_stale_version 拒绝' },
      figure_count: { type: 'integer', description: '可选：全案附图总数（≥ figure_number）；覆盖草稿保存的图数用于形式合规复核（例如多图案图 1 缺图号）' },
      patent_type: { type: 'string', enum: ['invention', 'utility_model'], description: '申请类型，缺省 invention；写入验收记录与草稿图面事实' },
      parent_acceptance_ref: { type: 'string', description: '可选：上一版案件级验收文件引用 figure_acceptance@<64 位摘要>；给出时把本图记录合并进该文件' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          revision: { type: 'integer', required: true },
          status: { type: 'string', enum: ['finalized'], required: true },
          figure_number: { type: 'integer', required: true },
          page_digest: { type: 'string', required: true },
          frozen_page_path: { type: 'string', required: true },
          acceptance_path: { type: 'string', required: true },
          acceptance_ref: { type: 'string', required: true },
          artifact_ref: { type: 'string', required: true },
          artifact_digest: { type: 'string', required: true },
          semantic_digest: { type: 'string', required: true },
          delivered_svg_sha256: { type: 'string', required: true },
          error_findings: { type: 'integer', required: true },
          approved_with_errors: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => {
        const lines = [
          `附图草稿定稿：图 ${String(value.figure_number)} 修订号 ${String(value.revision)} 已冻结（${value.status}）`,
          `冻结页：${value.frozen_page_path}（摘要 ${value.page_digest}）`,
          `验收文件：${value.acceptance_path}（引用 ${value.acceptance_ref}）`,
          `交付绑定：artifact_digest=${value.artifact_digest}，semantic_digest=${value.semantic_digest}，delivered_svg_sha256=${value.delivered_svg_sha256}`,
          value.approved_with_errors
            ? `定稿准入：代理人已确认带 ${String(value.error_findings)} 项 error 级发现定稿`
            : '定稿准入：error 级发现 0 项',
          '下一步：调 record_figure_review(scope=figure-delivery, artifact_digest, semantic_digest, delivered_svg_sha256, acceptance_ref) 签发交付审批 receipt 后即可用新的 acceptance_ref 成文。',
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec: ToolRunContext) {
      const cwd = await callCwd(deps, exec)
      const caseId = args.case_id
      const figureNumber = requireFigureNumber(args.figure_number, TOOL)
      const patentType: PatentType = args.patent_type ?? 'invention'
      const caseDir = resolveFigureDraftCaseDir({
        caseId,
        cwd,
        workRoot: deps.workRoot,
        allowCasePath: deps.allowCasePath,
        tool: TOOL,
      })

      const draft = await readFigureDraftForTool(caseDir, figureNumber, TOOL)
      if (draft === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          `案卷 ${caseId} 图 ${figureNumber} 没有草稿；请先用 draft_patent_figure 生成草稿后再定稿`,
          { tool: TOOL },
        )
      }
      if (draft.caseId !== brandString<CaseId>(caseId)) {
        throw new PatentToolError(
          'invalid_tool_input',
          `附图草稿案卷 ${draft.caseId} 与案号 ${caseId} 不一致`,
          { tool: TOOL },
        )
      }
      if (args.expected_revision !== draft.revision) {
        throw new PatentToolError(
          'file_stale_version',
          `附图草稿修订号已变化：基线 ${String(args.expected_revision)}，当前 ${String(draft.revision)}；请按当前修订号重试`,
          { tool: TOOL, expectedRevision: args.expected_revision, actualRevision: draft.revision },
        )
      }
      if (draft.status === 'finalized') {
        throw new PatentToolError(
          'file_conflict',
          `附图草稿修订号 ${String(draft.revision)} 已定稿；继续修改请先用 draft_patent_figure 传 expected_revision=${String(draft.revision)} 重开新修订号`,
          { tool: TOOL },
        )
      }

      const draftDir = dirname(figureDraftPath(caseDir, figureNumber))
      const draftSvgPath = join(draftDir, `fig-${String(figureNumber)}.svg`)
      let pageSvg: string
      try {
        pageSvg = await readFile(draftSvgPath, 'utf8')
      } catch (error) {
        throw new PatentToolError(
          'tool_execution_failed',
          `草稿附图页不可读：${draftSvgPath}（${errorMessage(error)}）；请重新运行 draft_patent_figure 生成草稿后再定稿`,
          { tool: TOOL },
        )
      }
      const pageDigest = sha256Hex(pageSvg)
      if (pageDigest !== draft.svgDigest) {
        throw new PatentToolError(
          'tool_execution_failed',
          `草稿附图页已被改动：文件摘要 ${pageDigest} 与记录 ${draft.svgDigest} 不一致；请重新运行 draft_patent_figure 后再定稿`,
          { tool: TOOL },
        )
      }
      const parentAcceptanceRef = args.parent_acceptance_ref
      if (parentAcceptanceRef !== undefined && !ACCEPTANCE_REF_PATTERN.test(parentAcceptanceRef)) {
        throw new PatentToolError(
          'invalid_tool_input',
          `parent_acceptance_ref 格式非法：${parentAcceptanceRef}；应为 figure_acceptance@<64 位小写十六进制摘要>`,
          { tool: TOOL },
        )
      }
      const requestedFigureCount = args.figure_count
      if (requestedFigureCount !== undefined
        && (!Number.isInteger(requestedFigureCount) || requestedFigureCount < figureNumber)) {
        throw new PatentToolError(
          'invalid_tool_input',
          `figure_count 必须是不小于图号 ${figureNumber} 的整数：${String(requestedFigureCount)}`,
          { tool: TOOL },
        )
      }

      const office = deps.targetOffice ?? 'cnipa'
      const context = draft.renderContext
      let renderCriteria: FigureDraftRenderOptions
      if (context !== undefined) {
        renderCriteria = context.renderOptions
      } else {
        renderCriteria = {
          textClearanceMm: clearanceMmForFigure(draftVectorLegacyType(draft.typeId) ?? draft.typeId),
          ...(deps.minFontMm === undefined ? {} : { minFontMm: deps.minFontMm }),
          ...(deps.leaderLabelGapMm === undefined ? {} : { labelGapMm: deps.leaderLabelGapMm }),
          ...(deps.leaderLabelGapToleranceMm === undefined ? {} : { labelGapToleranceMm: deps.leaderLabelGapToleranceMm }),
        }
      }
      const effectiveFigureCount = requestedFigureCount ?? context?.figureCount
      const complianceInput: DraftComplianceFacts = {
        ...(deps.minStrokeWidthThresholdMm === undefined ? {} : { minStrokeWidthThresholdMm: deps.minStrokeWidthThresholdMm }),
        ...(deps.minCharHeightThresholdMm === undefined ? {} : { minCharHeightThresholdMm: deps.minCharHeightThresholdMm }),
        ...(effectiveFigureCount === undefined ? {} : { figureCount: effectiveFigureCount }),
        ...(context === undefined ? {} : { hasCaption: context.hasCaption, metrics: context.metrics }),
      }
      const evaluation = evaluateDraftDelivery({
        draft,
        figureInput: draft.input,
        pageSvg,
        office,
        patentType,
        compliance: complianceInput,
        renderCriteria,
      })

      const errorFindings = evaluation.blockingFindings
      let approvedWithErrors = false
      if (errorFindings.length > 0) {
        const first = errorFindings[0]
        /* v8 ignore next -- errorFindings 已确认非空，首项必然存在。 */
        await requireHumanOverride(deps, exec, draft, errorFindings.length, first ?? 'error 级发现')
        approvedWithErrors = true
      }

      const frozenDir = join(draftDir, 'frozen')
      let evidence
      try {
        evidence = await buildDraftPageEvidence({
          caseDir,
          draft,
          pageSvg,
          pageDigest,
          office,
          patentType,
          frozenDir,
          evaluation,
          ...(parentAcceptanceRef === undefined ? {} : { parentAcceptanceRef }),
        })
      } catch (error) {
        if (error instanceof FigureAcceptanceRecordError) {
          throw new PatentToolError(
            'invalid_tool_input',
            `定稿验收文件合并失败：${errorMessage(error)}`,
            { tool: TOOL },
          )
        }
        throw new PatentToolError(
          'tool_execution_failed',
          `定稿交付证据生成失败：${errorMessage(error)}`,
          { tool: TOOL },
        )
      }

      let finalized: FigureDraft
      try {
        finalized = finalizeFigureDraft(draft, { expectedRevision: draft.revision, pageDigest })
        await publishFigureDraft(caseDir, finalized, draft.revision)
      } catch (error) {
        throw mapFigureDraftError(error, TOOL)
      }
      return {
        revision: finalized.revision,
        status: 'finalized' as const,
        figure_number: figureNumber,
        page_digest: pageDigest,
        frozen_page_path: relative(cwd, evidence.frozenPagePath),
        acceptance_path: relative(cwd, evidence.acceptanceCopyPath),
        acceptance_ref: evidence.acceptanceRef,
        artifact_ref: evidence.artifactRef,
        artifact_digest: evidence.artifactDigest,
        semantic_digest: evidence.semanticDigest,
        delivered_svg_sha256: evidence.deliveredSvgSha256,
        error_findings: errorFindings.length,
        approved_with_errors: approvedWithErrors,
      }
    },
  })
}
