/**
 * `record_figure_review`：由宿主审批服务签发附图审批凭证。
 *
 * 这是唯一能产生 `ApprovalReceiptEnvelope` 的模型面入口。工具先向部署的审批服务
 * 提问，只有 `allowed-once` 才构造 receipt、计算 `receiptRef` 并写入内容寻址存储；
 * 模型给出的摘要与说明只是待审批内容，签发方由部署配置决定。`figure-plan` 直接
 * 接收规划并自行计算摘要；给出 `acceptance_out` 时把图级 receipt 写回验收记录。
 * @module @deepseek-ai/dsh-patent-tools/tool/record-figure-review
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterSchemaSpec, ToolDefinition, ToolRunContext, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { approvalCaseId, resolveApprovalSignerSettings } from '@deepseek-ai/dsh-patent-core'
import type { ApprovalReceipt, ApprovalScope } from '@deepseek-ai/dsh-patent-core'
import {
  bindArtifactStore,
  putApprovalReceiptInStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { figurePlanDigest, readFigurePlanDraft } from '../figure/plan.ts'
import type { FigurePlanDraft } from '../figure/plan.ts'
import type { ApprovalFace } from './internal/approval-gate.ts'
import {
  updateAcceptanceRef,
  updateLegacyAcceptance,
  type AcceptanceUpdateResult,
} from './internal/acceptance-update.ts'
import { artifactStore, resolveCaseDir } from './internal/workflow-helpers.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

/** 依赖注入；签发方与审批服务由宿主组合点提供。 */
export type RecordFigureReviewDeps = {
  /** 路径基准，默认 process.cwd()。 */
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /**
   * 部署的 `workbenchCaseRoot`；配置后案号只能是单段目录名，案卷目录解析到
   * `<workbenchCaseRoot>/<案号>`，与成文侧同源。
   */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /**
   * 本部署的签发方标识；未配置时工具报 `setup_required`。模型输入不能覆盖它。
   */
  issuer?: string
  /**
   * 本部署的审批签名密钥；给出时 receipt 带 HMAC-SHA256 签名，校验方拒绝未签名信封。
   * 密钥必须来自模型不可读的部署配置。
   */
  approvalKey?: string
  /** CAD 准入豁免范围的独立签发方；不能与普通附图审批签发方相同。 */
  waiverIssuer?: string
  /** CAD 准入豁免范围的独立签名密钥。 */
  waiverApprovalKey?: string
  /** 惰性解析审批服务；未挂载时同样报 `setup_required`。 */
  approval?: () => ApprovalFace | undefined
  /** 可注入的审批时间，测试用；缺省取当前时间。 */
  now?: () => Date
  /** Resolve one fresh call-scoped managed operation; omitted or undefined keeps legacy behavior. */
  resolveManagedScope?: (exec: ToolRunContext, args: RecordFigureReviewInput) => Promise<CaseToolScope | undefined>
}

/** 附图审批工具允许的范围；发明认知确认由 `record_insight_confirmation` 处理。 */
type FigureReviewScope = Exclude<ApprovalScope, 'insight-confirmation'>

/** 输入：审批范围、绑定摘要与可选验收文件回填。 */
export type RecordFigureReviewInput = {
  /** 案件 id；用于定位 `<caseDir>/artifacts/`。 */
  case_id: string
  /** 审批范围；决定必须提供哪些摘要。 */
  scope: FigureReviewScope
  /** 审批人展示名；只用于展示，缺省 `user`。 */
  reviewer?: string
  /** 复核备注。 */
  note?: string
  /** 旧字段：规划审批改为直接给出 {@link plan}；给出 `plan_digest` 即拒绝。 */
  plan_digest?: string
  /** scope=figure-plan 时必填：canonical `FigurePlan` 内容；由工具校验并计算 `planDigest`。 */
  plan?: unknown
  /** scope=figure-semantic 时必填：legacy 通路取 `legacySemanticDigest`。 */
  semantic_digest?: string
  /** scope=figure-delivery 时必填：artifact 的 `artifactDigest`。 */
  artifact_digest?: string
  /** scope=figure-delivery 时必填：实际呈现给审批人的 SVG 完整哈希。 */
  delivered_svg_sha256?: string
  /** scope=evidence-confirmation 时必填：canonical EvidenceRef 的摘要。 */
  evidence_digest?: string
  /** scope=cad-admission-waiver 时必填：canonical CAD 准入豁免记录摘要。 */
  waiver_digest?: string
  /** scope=filing-formal 时必填：当前草案的版本化投影摘要（`sha256:<64 hex>`）。 */
  draft_digest?: string
  /** 验收文件路径；给出时把 receiptRef 写回该文件的选定图记录。 */
  acceptance_out?: string
  /** 验收文件的内容寻址引用 `figure_acceptance@<64 位摘要>`；与 acceptance_out 二选一。 */
  acceptance_ref?: string
  /** 验收文件含多图记录时用于选定图号。 */
  figure_number?: number
}

/** 输出：已签发的引用与可选验收回填回执。 */
export type RecordFigureReviewOutput = {
  case_id: string
  scope: FigureReviewScope
  /** `figure_review@<64 位摘要>`。 */
  receipt_ref: string
  /** scope=figure-plan 时返回工具计算的规划摘要，供调用方写入规划。 */
  plan_digest?: string
  /** scope=filing-formal 时返回签认绑定的草案摘要。 */
  draft_digest?: string
  issuer: string
  reviewer: string
  reviewed_at: string
  acceptance?: {
    /** 回填后的新 `figure_acceptance@<64 位摘要>`；正式成文使用它。 */
    ref: string
    /** 写盘副本的工作区相对或绝对路径；只写存储时省略。 */
    path?: string
    recordDigest: string
    approvalReceiptRef: string
  }
}

/** 完整摘要格式；与 core 的校验一致，在提问前就拒绝拼写错误。 */
const SHA256_PATTERN = /^[0-9a-f]{64}$/

/** 可作为审批绑定的摘要字段。 */
type ReviewDigestField =
  | 'semantic_digest'
  | 'artifact_digest'
  | 'delivered_svg_sha256'
  | 'evidence_digest'
  | 'waiver_digest'
  | 'draft_digest'

/** 每个 scope 必须且只能提供的摘要字段。 */
const SCOPE_DIGESTS: Readonly<Record<FigureReviewScope, readonly ReviewDigestField[]>> = {
  'figure-plan': [],
  'figure-semantic': ['semantic_digest'],
  'figure-delivery': ['artifact_digest', 'semantic_digest', 'delivered_svg_sha256'],
  'evidence-confirmation': ['evidence_digest'],
  'filing-formal': ['draft_digest'],
  'cad-admission-waiver': ['waiver_digest'],
}

const ALL_DIGEST_FIELDS = [
  'semantic_digest',
  'artifact_digest',
  'delivered_svg_sha256',
  'evidence_digest',
  'waiver_digest',
  'draft_digest',
] as const satisfies readonly ReviewDigestField[]

/** 规划参数：canonical FigurePlan 内容；摘要由工具计算。 */
const PLAN_PARAMETER = {
  type: 'object',
  additionalProperties: false,
  description: 'scope=figure-plan 时必填：canonical FigurePlan 内容；不能自带 planDigest 或 approvalReceiptRef',
  properties: {
    version: { type: 'integer', const: 1, required: true },
    caseId: { type: 'string', required: true, description: '必须与 case_id 一致' },
    applicationType: {
      type: 'string',
      required: true,
      enum: ['invention', 'utility_model'] as const,
    },
    items: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          figureNumber: { type: 'integer', required: true, description: '案件内唯一的图号，从 1 起' },
          typeId: { type: 'string', required: true, description: '规范图型 id，不接受旧工具名' },
          purpose: { type: 'string', required: true, description: '表达目的，一句；进入附图说明' },
          content: {
            type: 'string',
            enum: ['structure', 'circuit', 'effect', 'process', 'schematic', 'appearance', 'unknown'] as const,
            description: '显式内容类别；缺省由图型推导',
          },
          source: {
            type: 'string',
            enum: ['cad-model', 'vector', 'line-art', 'raster-container', 'photo', 'unknown'] as const,
            description: '图面来源；位图容器不等同照片',
          },
          components: { type: 'array', required: true, items: { type: 'string' } },
          views: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: {
                  type: 'string',
                  required: true,
                  enum: ['primary', 'section', 'detail', 'auxiliary', 'state'] as const,
                },
                name: { type: 'string' },
              },
            },
          },
          rationale: { type: 'string', required: true, description: '为什么需要这一幅' },
        },
      },
    },
    excluded: {
      type: 'array',
      required: true,
      description: '被排除的候选图型与可读理由；可为空数组',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          typeId: { type: 'string', required: true, description: '规范图型 id' },
          reason: { type: 'string', required: true, description: '排除理由，不能为空' },
        },
      },
    },
  },
} as const satisfies ValueSchemaSpec

/** scope 的中文标签，用于审批问题与输出。 */
const SCOPE_LABELS: Readonly<Record<FigureReviewScope, string>> = {
  'figure-plan': '附图规划',
  'figure-semantic': '附图语义',
  'figure-delivery': '附图交付',
  'evidence-confirmation': '证据确认',
  'filing-formal': '申请文件正式提交签认',
  'cad-admission-waiver': 'CAD 准入豁免',
}

const DESCRIPTION = [
  '为一张附图、一份附图规划或申请文件正式提交记录人工审批结论。本工具向部署的审批服务提问；只有用户放行后才签发审批凭证（receipt），并写入案件的只读内容寻址存储。',
  '',
  'scope 决定绑定什么：',
  '- figure-plan：直接给出 plan（canonical FigurePlan 内容），工具校验后计算 plan_digest 并绑定审批。规划审批只确认图号、图型与表达目的，不等于语义或交付获批；规划项的空目的、空理由与排除项的空理由都会被拒绝。',
  '- figure-semantic：semantic_digest；旧通路取 artifact 的 legacySemanticDigest。',
  '- figure-delivery：artifact_digest、semantic_digest、delivered_svg_sha256；同一 artifactDigest 下 SVG 字节变化必须重新审批。',
  '- evidence-confirmation：evidence_digest，canonical EvidenceRef 的完整 SHA-256。',
  '- cad-admission-waiver：waiver_digest，canonical CAD 准入豁免记录的完整 SHA-256；只授权忽略列明的检查项，不能替代事实确认、语义审批或交付审批。',
  '- filing-formal：draft_digest（`sha256:<64 位摘要>`），申请文件正式提交签认；绑定 caseId、当前草案摘要与 deliveryProfile=formal，只有用户放行后才签发。',
  '',
  '非规划 scope 必须且只能给出对应的摘要。scope=figure-delivery 时可给出 acceptance_out 或 acceptance_ref，把 receiptRef 写入验收文件选定图的 manualReview.approvalReceiptRef，重算记录与文件摘要，并把新版本写入内容寻址存储、返回新的 figure_acceptance@ 引用；多图文件用 figure_number 选图。规划、语义与证据审批都不接受验收文件回填，其引用应与对应对象一起保存。验收文件副本路径位于工作区或案卷目录。',
  '',
  '签发方由部署配置决定，模型不能指定；手写 JSON 或普通文件写入不构成审批证据。审批被拒、取消或没有可用的审批服务时，本工具失败，不产生 receipt。',
].join('\n')

/** 工具入参 schema。 */
const PARAMETERS = {
  case_id: { type: 'string', required: true, description: '案件 id，用于定位 <caseDir>/artifacts/' },
  scope: {
    type: 'string',
    required: true,
    enum: ['figure-plan', 'figure-semantic', 'figure-delivery', 'evidence-confirmation', 'filing-formal', 'cad-admission-waiver'] as const,
    description: '审批范围：规划 / 语义 / 交付 / 单条证据确认 / 申请文件正式提交签认 / CAD 准入豁免',
  },
  reviewer: { type: 'string', description: '审批人展示名，默认 user；只用于展示，不是签发方' },
  note: { type: 'string', description: '复核备注' },
  plan: PLAN_PARAMETER,
  semantic_digest: { type: 'string', description: 'scope=figure-semantic 时必填：semanticDigest（旧通路为 legacySemanticDigest）' },
  artifact_digest: { type: 'string', description: 'scope=figure-delivery 时必填：artifactDigest' },
  delivered_svg_sha256: { type: 'string', description: 'scope=figure-delivery 时必填：实际呈现给审批人的 SVG 完整哈希' },
  evidence_digest: { type: 'string', description: 'scope=evidence-confirmation 时必填：canonical EvidenceRef 的完整摘要' },
  waiver_digest: { type: 'string', description: 'scope=cad-admission-waiver 时必填：canonical CAD 准入豁免记录的完整摘要' },
  draft_digest: { type: 'string', description: 'scope=filing-formal 时必填：当前草案的版本化投影摘要 `sha256:<64 位摘要>`' },
  acceptance_out: { type: 'string', description: '验收文件路径；给出时把 receiptRef 写回选定图记录' },
  acceptance_ref: { type: 'string', description: '验收文件的内容寻址引用 figure_acceptance@<64 位摘要>；与 acceptance_out 二选一' },
  figure_number: { type: 'integer', description: '验收文件含多图记录时的目标图号' },
} satisfies ParameterSchemaSpec

/**
 * Build the `record_figure_review` tool.
 * @param deps - 部署签发方与审批服务解析器。
 * @returns a registry-ready tool definition.
 */
export function createRecordFigureReviewTool(deps: RecordFigureReviewDeps = {}): ToolDefinition {
  return defineTool({
    name: 'record_figure_review',
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          case_id: { type: 'string', required: true },
          scope: {
            type: 'string',
            required: true,
            enum: ['figure-plan', 'figure-semantic', 'figure-delivery', 'evidence-confirmation', 'filing-formal', 'cad-admission-waiver'] as const,
          },
          receipt_ref: { type: 'string', required: true },
          plan_digest: { type: 'string' },
          draft_digest: { type: 'string' },
          issuer: { type: 'string', required: true },
          reviewer: { type: 'string', required: true },
          reviewed_at: { type: 'string', required: true },
          acceptance: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ref: { type: 'string', required: true },
              path: { type: 'string' },
              recordDigest: { type: 'string', required: true },
              approvalReceiptRef: { type: 'string', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `已记录${SCOPE_LABELS[value.scope]}审批：${value.receipt_ref}`,
          `- 案件：${value.case_id}`,
          `- 签发方：${value.issuer}；审批人：${value.reviewer}；时间：${value.reviewed_at}`,
          ...(value.plan_digest === undefined ? [] : [`- 规划摘要：${value.plan_digest}`]),
          ...(value.draft_digest === undefined ? [] : [`- 草案摘要：${value.draft_digest}`]),
          ...(value.acceptance === undefined
            ? []
            : [`- 验收文件：${value.acceptance.ref}${value.acceptance.path === undefined ? '' : `（副本 ${value.acceptance.path}）`}（recordDigest ${value.acceptance.recordDigest}）`]),
        ].join('\n'),
      }],
    },
    async execute(args, exec) {
      return recordFigureReview(args, deps, exec)
    },
  })
}

/** 通过入参校验的审批请求；规划审批携带已校验内容与工具计算的摘要。 */
type PreparedReview =
  | { readonly scope: 'figure-plan'; readonly plan: FigurePlanDraft; readonly planDigest: string }
  | { readonly scope: 'figure-semantic'; readonly semanticDigest: string }
  | { readonly scope: 'evidence-confirmation'; readonly evidenceDigest: string }
  | { readonly scope: 'cad-admission-waiver'; readonly waiverDigest: string }
  | { readonly scope: 'filing-formal'; readonly draftDigest: string }
  | {
    readonly scope: 'figure-delivery'
    readonly artifactDigest: string
    readonly semanticDigest: string
    readonly deliveredSvgSha256: string
    /** 仅交付审批可回填单图验收记录。 */
    readonly acceptanceOut?: string
    /** 内容寻址的验收文件引用；与 acceptanceOut 二选一。 */
    readonly acceptanceRef?: string
  }

/**
 * 校验入参、取得审批、签发 receipt，并按需回填验收文件。
 * @param args - 工具入参。
 * @param deps - 签发方、审批服务与时间源。
 * @param exec - 调用上下文，提供 agent、callId 与取消信号。
 * @returns 签发回执。
 * @throws PatentToolError 入参不合法、缺少签发方或审批服务、审批未放行，或验收回填失败。
 */
async function recordFigureReview(
  args: RecordFigureReviewInput,
  deps: RecordFigureReviewDeps,
  exec: ToolRunContext,
): Promise<RecordFigureReviewOutput> {
  const prepared = prepareReview(args)
  const planDigest = prepared.scope === 'figure-plan' ? prepared.planDigest : undefined
  const draftDigest = prepared.scope === 'filing-formal' ? prepared.draftDigest : undefined
  const waiverScope = prepared.scope === 'cad-admission-waiver'
  const rawIssuer = waiverScope ? deps.waiverIssuer : deps.issuer
  const rawApprovalKey = waiverScope ? deps.waiverApprovalKey : deps.approvalKey
  const issuerConfig = waiverScope ? 'Config.figureWaiverApprovalIssuer' : 'Config.figureApprovalIssuer'
  const keyConfig = waiverScope ? 'Config.figureWaiverApprovalKey' : 'Config.figureApprovalKey'
  const resolvedSigner = resolveApprovalSignerSettings({ issuer: rawIssuer, signingKey: rawApprovalKey })
  if (resolvedSigner.kind !== 'configured') {
    const issuerMissing = rawIssuer === undefined || rawIssuer.trim().length === 0
    throw new PatentToolError(
      'setup_required',
      issuerMissing
        ? `本部署未配置当前审批范围的签发方（${issuerConfig}），record_figure_review 无法签发审批凭证。`
        : `本部署配置的当前审批范围签名密钥无效或缺失（${keyConfig}）：未签名的 receipt 拦不住模型自造审批；请从模型不可读的部署环境注入非空密钥后再记录。`,
      { tool: 'record_figure_review' },
    )
  }
  const { issuer, signingKey: approvalKey } = resolvedSigner.signer
  if (waiverScope && deps.issuer !== undefined && issuer === deps.issuer.trim()) {
    throw new PatentToolError(
      'setup_required',
      'CAD 准入豁免必须使用独立于普通附图审批的签发方，不能与 Config.figureApprovalIssuer 共用身份。',
      { tool: 'record_figure_review' },
    )
  }
  const reviewer = (args.reviewer === undefined || args.reviewer.length === 0 ? 'user' : args.reviewer).trim()
  if (reviewer.length === 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'reviewer 不能为空白；省略该参数或提供非空审批人名称。',
      { tool: 'record_figure_review' },
    )
  }
  const approval = deps.approval?.()
  if (approval === undefined) {
    throw new PatentToolError(
      'setup_required',
      '本部署未挂载审批服务，record_figure_review 无法取得人工审批；挂载审批服务后再记录审批。',
      { tool: 'record_figure_review' },
    )
  }
  const agent = exec.agent
  if (agent === undefined) {
    throw new PatentToolError(
      'setup_required',
      'record_figure_review 必须在有调用 agent 的回合内执行，才能向该会话提问并记录审批审计。',
      { tool: 'record_figure_review' },
    )
  }
  const managedScope = deps.resolveManagedScope === undefined
    ? undefined
    : await deps.resolveManagedScope(exec, args)
  if (managedScope !== undefined) {
    if (args.case_id !== String(managedScope.matterId)) {
      throw new PatentToolError(
        'invalid_tool_input',
        `case_id ${args.case_id} 与当前受管案件 ${String(managedScope.matterId)} 不一致`,
        { tool: 'record_figure_review' },
      )
    }
    if (args.acceptance_out !== undefined) {
      throw new PatentToolError(
        'invalid_tool_input',
        '受管案件不能通过 acceptance_out 写可读文件；请使用 acceptance_ref，由公共提交后物化。',
        { tool: 'record_figure_review' },
      )
    }
  }
  const policy = approval.policyOf(agent)
  let outcome: ApprovalOutcome
  try {
    outcome = await approval.request({
      agent,
      toolName: 'record_figure_review',
      callId: exec.callId,
      reason: reviewQuestion(args, prepared),
      signal: exec.signal,
    })
  } catch (error) {
    throw new PatentToolError(
      'permission_denied',
      `附图审批无法取得结论（${errorMessage(error)}），按拒绝处理；未签发 receipt。`,
      { tool: 'record_figure_review' },
    )
  }
  if (outcome !== 'allowed-once') throw refusal(outcome, policy)
  const reviewedAt = (deps.now?.() ?? new Date()).toISOString()
  const receipt = buildReceipt(args, prepared, issuer, reviewer, reviewedAt)
  let envelope: Awaited<ReturnType<typeof putApprovalReceiptInStore>>
  let acceptance: AcceptanceUpdateResult | undefined
  if (managedScope !== undefined) {
    envelope = await putApprovalReceiptInStore(managedScope.artifacts, receipt, approvalKey)
    if (prepared.scope === 'figure-delivery' && prepared.acceptanceRef !== undefined) {
      acceptance = await updateAcceptanceRef(
        args,
        managedScope.artifacts,
        prepared.acceptanceRef,
        envelope.receiptRef,
        prepared.artifactDigest,
      )
    }
    await managedScope.registerCandidate({
      inputRefs: reviewInputRefs(prepared, envelope.receiptRef, acceptance?.ref),
    })
  } else {
    const cwd = await callCwd(deps, exec)
    const caseDir = resolveCaseDir(args.case_id, cwd, deps.workRoot, deps.allowCasePath === true)
    const store = bindArtifactStore(artifactStore(cwd, deps.workRoot, deps.allowCasePath === true), caseDir)
    envelope = await putApprovalReceiptInStore(store, receipt, approvalKey)
    acceptance = prepared.scope === 'figure-delivery'
      && (prepared.acceptanceOut !== undefined || prepared.acceptanceRef !== undefined)
      ? await updateLegacyAcceptance(args, prepared, cwd, caseDir, store, envelope.receiptRef, prepared.artifactDigest)
      : undefined
  }
  return {
    case_id: args.case_id,
    scope: args.scope,
    receipt_ref: envelope.receiptRef,
    ...(planDigest === undefined ? {} : { plan_digest: planDigest }),
    ...(draftDigest === undefined ? {} : { draft_digest: draftDigest }),
    issuer,
    reviewer,
    reviewed_at: reviewedAt,
    ...(acceptance === undefined ? {} : { acceptance }),
  }
}

/**
 * 在提问前校验入参，并返回绑定好摘要的审批请求。
 *
 * 规划审批直接接收 `plan`，由工具计算摘要；旧的 `plan_digest` 只报错并说明
 * 替代方式。只有交付审批可以回填单图验收记录：`figure-plan` receipt 只绑定
 * 规划，语义 receipt 也不是图级交付审批。
 * @param args - 工具入参。
 * @returns 已校验的审批请求。
 * @throws PatentToolError 缺项、多项、摘要格式、规划内容或回填目标不合法。
 */
function prepareReview(args: RecordFigureReviewInput): PreparedReview {
  validateScopeDigests(args)
  if (args.scope === 'figure-plan') return preparePlan(args)
  if (args.acceptance_out !== undefined && args.acceptance_ref !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'acceptance_out 与 acceptance_ref 只能给出一个：前者写盘副本，后者读内容寻址存储。',
      { tool: 'record_figure_review' },
    )
  }
  if (args.scope !== 'figure-delivery' && (args.acceptance_out !== undefined || args.acceptance_ref !== undefined)) {
    throw new PatentToolError(
      'invalid_tool_input',
      `scope=${args.scope} 不接受 acceptance_out/acceptance_ref：只有 figure-delivery receipt 可以回填单图验收记录。`,
      { tool: 'record_figure_review' },
    )
  }
  switch (args.scope) {
    case 'figure-semantic':
      return { scope: 'figure-semantic', semanticDigest: requiredDigest(args, 'semantic_digest') }
    case 'evidence-confirmation':
      return { scope: 'evidence-confirmation', evidenceDigest: requiredDigest(args, 'evidence_digest') }
    case 'cad-admission-waiver':
      return { scope: 'cad-admission-waiver', waiverDigest: requiredDigest(args, 'waiver_digest') }
    case 'filing-formal':
      return { scope: 'filing-formal', draftDigest: requiredDigest(args, 'draft_digest') }
    case 'figure-delivery':
      return {
        scope: 'figure-delivery',
        artifactDigest: requiredDigest(args, 'artifact_digest'),
        semanticDigest: requiredDigest(args, 'semantic_digest'),
        deliveredSvgSha256: requiredDigest(args, 'delivered_svg_sha256'),
        ...(args.acceptance_out === undefined ? {} : { acceptanceOut: args.acceptance_out }),
        ...(args.acceptance_ref === undefined ? {} : { acceptanceRef: args.acceptance_ref }),
      }
  }
}

/**
 * 校验并返回规划审批内容。
 * @param args - 工具入参，调用方已确认 scope 为 `figure-plan`。
 * @returns 已校验的规划与工具计算的摘要。
 * @throws PatentToolError 缺少规划、规划不合法、案件不一致或回填了验收记录。
 */
function preparePlan(args: RecordFigureReviewInput): PreparedReview {
  if (args.acceptance_out !== undefined || args.acceptance_ref !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      '规划审批不接受 acceptance_out/acceptance_ref：figure-plan receipt 只绑定 FigurePlan，不等于单图语义或交付获批；请把引用与规划一起保存。',
      { tool: 'record_figure_review' },
    )
  }
  if (args.plan === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'scope=figure-plan 必须提供 plan（canonical FigurePlan 内容）；工具校验后计算 planDigest 并绑定审批。',
      { tool: 'record_figure_review' },
    )
  }
  let plan: FigurePlanDraft
  try {
    plan = readFigurePlanDraft(args.plan)
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      `FigurePlan 不合法：${errorMessage(error)}`,
      { tool: 'record_figure_review' },
    )
  }
  if (plan.caseId !== args.case_id) {
    throw new PatentToolError(
      'invalid_tool_input',
      `FigurePlan.caseId ${plan.caseId} 与 case_id ${args.case_id} 不一致；规划审批只绑定同一案件。`,
      { tool: 'record_figure_review' },
    )
  }
  return { scope: 'figure-plan', plan, planDigest: figurePlanDigest(plan) }
}

/**
 * 校验摘要字段：本 scope 的必填项齐全且格式正确，其他 scope 的摘要不得出现。
 * @param args - 工具入参。
 * @throws PatentToolError 缺项、多项或摘要格式不合法。
 */
function validateScopeDigests(args: RecordFigureReviewInput): void {
  if (args.plan_digest !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      `scope=${args.scope} 不接受 plan_digest；规划审批请直接给出 plan，由工具计算 planDigest。`,
      { tool: 'record_figure_review' },
    )
  }
  if (args.scope !== 'figure-plan' && args.plan !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      `scope=${args.scope} 不接受 plan；该字段只用于规划审批。`,
      { tool: 'record_figure_review' },
    )
  }
  const required = SCOPE_DIGESTS[args.scope]
  for (const field of ALL_DIGEST_FIELDS) {
    const value = args[field]
    if (!required.includes(field) && value !== undefined) {
      throw new PatentToolError(
        'invalid_tool_input',
        `scope=${args.scope} 不接受 ${field}；该字段属于其他审批范围。`,
        { tool: 'record_figure_review' },
      )
    }
    if (value !== undefined) {
      const valid = field === 'draft_digest'
        ? /^sha256:[0-9a-f]{64}$/u.test(value)
        : SHA256_PATTERN.test(value)
      if (!valid) {
        throw new PatentToolError(
          'invalid_tool_input',
          field === 'draft_digest'
            ? `draft_digest 必须是 sha256:<64 位小写十六进制摘要>：${value}`
            : `${field} 必须是完整 64 位小写十六进制摘要：${value}`,
          { tool: 'record_figure_review' },
        )
      }
    }
  }
}

/**
 * 构造 canonical receipt；摘要来自已校验的审批请求，签发方与时间来自宿主。
 * @param args - 工具入参；提供案件 id。
 * @param prepared - 已通过校验的审批请求。
 * @param issuer - 部署签发方。
 * @param reviewer - 审批人展示名。
 * @param reviewedAt - ISO 8601 审批时间。
 * @returns 按 scope 绑定的 receipt。
 */
function buildReceipt(
  args: RecordFigureReviewInput,
  prepared: PreparedReview,
  issuer: string,
  reviewer: string,
  reviewedAt: string,
): ApprovalReceipt {
  const base = {
    version: 1 as const,
    caseId: approvalCaseId(args.case_id),
    decision: 'approved' as const,
    reviewer,
    reviewedAt,
    issuer,
  }
  if (prepared.scope === 'figure-plan') {
    return { ...base, scope: 'figure-plan', planDigest: prepared.planDigest }
  }
  switch (prepared.scope) {
    case 'figure-semantic':
      return { ...base, scope: 'figure-semantic', semanticDigest: prepared.semanticDigest }
    case 'figure-delivery':
      return {
        ...base,
        scope: 'figure-delivery',
        artifactDigest: prepared.artifactDigest,
        semanticDigest: prepared.semanticDigest,
        deliveredSvgSha256: prepared.deliveredSvgSha256,
      }
    case 'evidence-confirmation':
      return { ...base, scope: 'evidence-confirmation', evidenceDigest: prepared.evidenceDigest }
    case 'cad-admission-waiver':
      return { ...base, scope: 'cad-admission-waiver', waiverDigest: prepared.waiverDigest }
    case 'filing-formal':
      return {
        ...base,
        scope: 'filing-formal',
        deliveryProfile: 'formal',
        draftDigest: prepared.draftDigest,
      }
  }
}

/** Collect the exact approval inputs and issued references recorded on a managed candidate. */
function reviewInputRefs(
  prepared: PreparedReview,
  receiptRef: string,
  updatedAcceptanceRef?: string,
): string[] {
  const refs = [receiptRef]
  switch (prepared.scope) {
    case 'figure-plan':
      refs.push(prepared.planDigest)
      break
    case 'figure-semantic':
      refs.push(prepared.semanticDigest)
      break
    case 'figure-delivery':
      refs.push(prepared.artifactDigest, prepared.semanticDigest, prepared.deliveredSvgSha256)
      if (prepared.acceptanceRef !== undefined) refs.push(prepared.acceptanceRef)
      if (updatedAcceptanceRef !== undefined) refs.push(updatedAcceptanceRef)
      break
    case 'evidence-confirmation':
      refs.push(prepared.evidenceDigest)
      break
    case 'cad-admission-waiver':
      refs.push(prepared.waiverDigest)
      break
    case 'filing-formal':
      refs.push(prepared.draftDigest)
      break
  }
  return refs
}

/**
 * 读取本 scope 的必填摘要；格式已由 {@link validateScopeDigests} 校验。
 * @param args - 工具入参。
 * @param field - 摘要字段。
 * @returns 同一个字符串。
 * @throws PatentToolError 字段缺失。
 */
function requiredDigest(args: RecordFigureReviewInput, field: ReviewDigestField): string {
  const value = args[field]
  if (value === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      `scope=${args.scope} 必须提供 ${field}。`,
      { tool: 'record_figure_review' },
    )
  }
  return value
}

/**
 * 审阅问题：规划列出图号、图型、目的与排除理由；其他 scope 列出绑定的完整摘要。
 * @param args - 工具入参。
 * @param prepared - 已通过校验的审批请求。
 * @returns 中文审批问题。
 */
function reviewQuestion(args: RecordFigureReviewInput, prepared: PreparedReview): string {
  if (prepared.scope === 'figure-plan') return planQuestion(args, prepared.plan, prepared.planDigest)
  if (prepared.scope === 'filing-formal') {
    return `为案件 ${args.case_id} 记录申请文件正式提交签认：deliveryProfile=formal、draftDigest=${prepared.draftDigest}。是否确认按正式档提交并签发签认凭证？`
  }
  const parts = SCOPE_DIGESTS[prepared.scope]
    .map(field => `${field.replace(/_digest|_sha256/u, '')}=${requiredDigest(args, field)}`)
  return `为案件 ${args.case_id} 记录${SCOPE_LABELS[prepared.scope]}审批：${parts.join('、')}。是否确认并签发审批凭证？`
}

/**
 * 规划审批问题：把被审批的图与排除理由直接呈现给用户，避免只凭摘要放行。
 * @param args - 工具入参。
 * @param plan - 已校验的规划。
 * @param planDigest - 工具计算的规划摘要。
 * @returns 多行中文审批问题。
 */
function planQuestion(args: RecordFigureReviewInput, plan: FigurePlanDraft, planDigest: string): string {
  const lines = [`为案件 ${args.case_id} 记录附图规划审批：`]
  for (const item of plan.items) {
    const details = [
      ...(item.content === undefined ? [] : [`内容 ${item.content}`]),
      ...(item.source === undefined ? [] : [`来源 ${item.source}`]),
    ]
    const suffix = details.length === 0 ? '' : `（${details.join('，')}）`
    lines.push(`- 图${item.figureNumber} ${item.typeId}${suffix}：${item.purpose}`)
  }
  for (const exclusion of plan.excluded) {
    lines.push(`- 排除 ${exclusion.typeId}：${exclusion.reason}`)
  }
  lines.push(`planDigest=${planDigest}`)
  lines.push('规划审批只确认图号、图型与表达目的；部件、关系与标注的语义仍需单独审批。是否确认并签发审批凭证？')
  return lines.join('\n')
}

/**
 * 审批未放行时的工具错误。
 * @param outcome - 审批服务返回的结论。
 * @param policy - 会话当前的审批策略。
 * @returns 带稳定 code 的错误。
 */
function refusal(outcome: ApprovalOutcome, policy: 'ask' | 'never'): PatentToolError {
  if (outcome === 'cancelled') {
    return new PatentToolError('permission_cancelled', '附图审批被取消，未签发 receipt。', { tool: 'record_figure_review' })
  }
  const detail = policy === 'never'
    ? '本会话审批策略为 never：审批提示不会弹出，操作被自动拒绝。这不是用户对本次审批的否决——请把权限模式切回会弹审批的模式后重试。'
    : `审批结果为 ${outcome}`
  const code = outcome === 'unavailable' ? 'setup_required' : 'permission_denied'
  return new PatentToolError(code, `附图审批未放行：${detail}；未签发 receipt。`, { tool: 'record_figure_review' })
}
