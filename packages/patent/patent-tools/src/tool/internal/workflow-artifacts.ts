/**
 * `patent_workflow_run` 的制品入参解析。
 *
 * 调用方只凭案件内的 `<name>@<digest>` 引用指定上一轮制品；本模块按 ref 读取正文、
 * 映射到工作流上下文的 state 键，并返回可供结果回执的解析记录。名字与 digest 都必须
 * 与请求一致：白名单外的名字、格式错误的 ref、缺失的文件与 digest 不符都在运行前失败，
 * 不回退到「最新一版」。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/workflow-artifacts
 */

import {
  ARTIFACT_NAMES,
  ArtifactError,
  createUnconfinedArtifactStore,
  parseArtifactRef,
  type ArtifactName,
  type ArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'

/** 工具面的一条制品引用。 */
export type WorkflowArtifactInput = {
  /** 白名单内的具名制品名。 */
  name: string
  /** `<name>@<12 位十六进制 digest>`。 */
  ref: string
}

/** 工作流 state 制品名；附图证据与审批信封不是工作流输入。 */
type WorkflowArtifactName = Exclude<
  ArtifactName,
  'drawing_artifact' | 'figure_acceptance' | 'figure_review' | 'filing_review' | 'cad_review_thread' | 'insight_confirmation'
>

/**
 * 制品名 → 注入工作流上下文的 state 键。
 *
 * `oa_previous_claims` 同时供给 `previous_claims` 与 `claims`：`previous_claims`
 * 供 response-plan 比对，`claims` 只是调用方没有显式传入本轮权项时的回退。
 */
const ARTIFACT_STATE_KEYS: Readonly<Record<WorkflowArtifactName, readonly string[]>> = {
  claims_draft: ['claims'],
  oa_previous_claims: ['previous_claims', 'claims'],
  spec_draft: ['previous_specification'],
  claim_strategy: ['previous_claim_strategy'],
  oa_previous_claim_strategy: ['previous_claim_strategy'],
  feature_table: ['previous_feature_table'],
  search_summary: ['previous_search_summary'],
  response_plan: ['previous_response_plan'],
}

/** 制品名 → 产出阶段；索引不可读、元数据缺席时用于回执兜底。 */
const ARTIFACT_PRODUCER_STAGES: Readonly<Record<WorkflowArtifactName, string>> = {
  claims_draft: 'draft_claims',
  oa_previous_claims: 'draft_claims',
  spec_draft: 'draft_specification',
  claim_strategy: 'claim_strategy',
  oa_previous_claim_strategy: 'claim_strategy',
  feature_table: 'claim_strategy',
  search_summary: 'search',
  response_plan: 'response-plan',
}

const ARTIFACT_NAME_SET: ReadonlySet<string> = new Set(ARTIFACT_NAMES)

/** 附图证据、审批信封与审核 receipt 只供成文复核，不能注入工作流 state。 */
function isWorkflowArtifactName(name: string): name is WorkflowArtifactName {
  return name !== 'drawing_artifact' && name !== 'figure_acceptance' && name !== 'figure_review'
    && name !== 'filing_review' && name !== 'cad_review_thread' && name !== 'insight_confirmation'
}

/** 已解析制品：名字、内容 digest 与产出阶段。 */
export type ResolvedArtifactReceipt = {
  /** 制品名。 */
  name: WorkflowArtifactName
  /** 内容 digest。 */
  digest: string
  /** 产出该制品的阶段 id。 */
  stageId: string
}

/** 因调用方显式入参优先而未注入的制品。 */
export type OverriddenArtifactReceipt = {
  /** 制品名。 */
  name: WorkflowArtifactName
  /** 内容 digest。 */
  digest: string
}

/** 一次制品解析的结果。 */
export type ResolvedWorkflowArtifacts = {
  /** 注入工作流上下文的 state 键与正文。 */
  state: Record<string, string>
  /** 已解析引用的回执。 */
  resolved: ResolvedArtifactReceipt[]
  /** 显式 claims 取胜而未注入的制品。 */
  overridden: OverriddenArtifactReceipt[]
}

/** 解析选项。 */
export type ResolveWorkflowArtifactsOptions = {
  /** 调用方是否提供了非空 `claims`；提供时 claims 类制品不注入，只记回执。 */
  claimsProvided: boolean
  /** 制品存储；缺省不设根。生产调用点应传入绑定案卷根的受限实例。 */
  store?: ArtifactStore
}

/**
 * 解析工具面的制品引用并映射到工作流 state 键。
 *
 * 同一 run 内重复名字、两个名字争同一 state 键、引用名与 `name` 不一致都在读取前
 * 拒绝；读取失败转换成带条目位置的工具错误。
 * @param caseDir - 案件根目录（绝对路径）。
 * @param artifacts - 工具面的制品引用列表。
 * @param options - 显式 claims 是否优先。
 * @returns 注入用的 state 与解析回执。
 * @throws PatentToolError 入参形状、引用或存储内容不合法。
 */
export async function resolveWorkflowArtifactInputs(
  caseDir: string,
  artifacts: readonly unknown[],
  options: ResolveWorkflowArtifactsOptions,
): Promise<ResolvedWorkflowArtifacts> {
  const state: Record<string, string> = {}
  const resolved: ResolvedArtifactReceipt[] = []
  const overridden: OverriddenArtifactReceipt[] = []
  const store = options.store ?? createUnconfinedArtifactStore()
  const seenNames = new Set<string>()
  const stateOwners = new Map<string, WorkflowArtifactName>()
  for (let index = 0; index < artifacts.length; index += 1) {
    const { name, ref } = readArtifactInput(artifacts[index], index)
    if (seenNames.has(name)) {
      throw invalid(`artifacts[${index}].name "${name}" 重复；同一 run 内每个制品名只能出现一次。`)
    }
    seenNames.add(name)
    const parsed = parseReference(ref, index, name)
    if (parsed.name !== name) {
      throw invalid(`artifacts[${index}] 的 name "${name}" 与 ref "${ref}" 的制品名 "${parsed.name}" 不一致。`)
    }
    const stateKeys = ARTIFACT_STATE_KEYS[parsed.name]
    // An explicit claims argument is authoritative, so a shared `claims` key is
    // not injected by either artifact and cannot contend for ownership.
    for (const stateKey of stateKeys) {
      if (stateKey === 'claims' && options.claimsProvided) continue
      const owner = stateOwners.get(stateKey)
      if (owner !== undefined) {
        throw invalid(`artifacts[${index}] 的 "${parsed.name}" 与 "${owner}" 都映射到 state 键 "${stateKey}"；同一 run 内只能提供其中一个。`)
      }
      stateOwners.set(stateKey, parsed.name)
    }
    const loaded = await loadReference(store, caseDir, ref, index, parsed.name)
    resolved.push({
      name: parsed.name,
      digest: parsed.digest,
      stageId: loaded.meta?.stageId ?? ARTIFACT_PRODUCER_STAGES[parsed.name],
    })
    let injected = false
    for (const stateKey of stateKeys) {
      // 调用方显式的本轮 claims 是权威输入；`previous_claims` 不受影响。
      if (stateKey === 'claims' && options.claimsProvided) continue
      state[stateKey] = loaded.text
      injected = true
    }
    if (!injected) overridden.push({ name: parsed.name, digest: parsed.digest })
  }
  return { state, resolved, overridden }
}

/** 校验一条制品入参的形状。 */
function readArtifactInput(value: unknown, index: number): { name: WorkflowArtifactName; ref: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid(`artifacts[${index}] 必须是 { name, ref } 对象。`)
  }
  const record = value as Record<string, unknown>
  const name = record['name']
  const ref = record['ref']
  if (typeof name !== 'string' || name.length === 0) {
    throw invalid(`artifacts[${index}].name 必须是非空字符串。`)
  }
  if (typeof ref !== 'string' || ref.length === 0) {
    throw invalid(`artifacts[${index}].ref 必须是非空字符串。`)
  }
  if (!ARTIFACT_NAME_SET.has(name)) {
    throw invalid(`artifacts[${index}].name "${name}" 不在白名单：${ARTIFACT_NAMES.join('、')}。`)
  }
  if (!isWorkflowArtifactName(name)) {
    throw invalid(`artifacts[${index}].name "${name}" 是附图证据制品，只能由成文复核读取，不能作为工作流输入。`)
  }
  return { name, ref }
}

/** 解析 ref，并把存储层的格式错误转换成工具错误。 */
function parseReference(ref: string, index: number, name: string): { name: WorkflowArtifactName; digest: string } {
  let parsed: { name: ArtifactName; digest: string }
  try {
    parsed = parseArtifactRef(ref)
  } catch (error) {
    throw artifactFailure(error, index, name, ref)
  }
  if (!isWorkflowArtifactName(parsed.name)) {
    throw invalid(`artifacts[${index}].ref "${ref}" 是附图证据制品，不能作为工作流输入。`)
  }
  return { name: parsed.name, digest: parsed.digest }
}

/** 按 ref 读取正文，并把存储层错误转换成工具错误。 */
async function loadReference(
  store: ArtifactStore,
  caseDir: string,
  ref: string,
  index: number,
  name: string,
): Promise<Awaited<ReturnType<ArtifactStore['getArtifact']>>> {
  try {
    return await store.getArtifact(caseDir, ref)
  } catch (error) {
    throw artifactFailure(error, index, name, ref)
  }
}

/** 把制品存储错误归入工具错误码；未知错误按执行失败上报。 */
function artifactFailure(error: unknown, index: number, name: string, ref: string): PatentToolError {
  const details = { tool: 'patent_workflow_run', artifact: name, ref }
  if (error instanceof ArtifactError) {
    const code = error.code === 'missing-artifact'
      || error.code === 'digest-mismatch'
      || error.code === 'index-unreadable'
      ? 'file_not_found'
      : 'invalid_tool_input'
    return new PatentToolError(code, `artifacts[${index}]（${name}，${ref}）: ${error.message}`, details)
  }
  /* v8 ignore next -- filesystem errors are Error values; the String fallback guards a contract violation. */
  const detail = error instanceof Error ? error.message : String(error)
  return new PatentToolError('tool_execution_failed', `artifacts[${index}]（${name}，${ref}）读取失败: ${detail}`, details)
}

/** 构造入参错误。 */
function invalid(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: 'patent_workflow_run' })
}
