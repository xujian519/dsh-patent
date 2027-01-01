/**
 * src/patent/workflow — 声明式工作流 manifest 校验（轻量守卫，替代 zod）。
 *
 * 从 workflow.ts 拆出，供 graph/adapter（manifestToGraph）在移植 P3.1 的
 * runWorkflow 执行器之前独立消费：非法 manifest 即抛 WorkflowError（fail-fast）。
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { MAX_WORKFLOW_RETRIES, WorkflowError, isWorkflowStrategy, type StageSelection, type WorkflowManifest, type WorkflowStage } from './types.ts'
import { parseConsumeRef } from './consume-ref.ts'
import { hasNestedQuantifier } from './regex-safety.ts'

/**
 * Manifest 校验（轻量守卫，替代 zod）：非法即抛错。
 * options.atomNames 提供时，额外校验已声明 atom 均存在（fail-fast）。
 *
 * 各校验域的调用顺序就是诊断的出现顺序；同一份 manifest 有多处非法时，先命中的
 * `throw` 决定用户看到哪一条，拆分校验块时不得改变。
 * @param manifest - 待校验的工作流 manifest。
 * @param options - 可选校验配置（atomNames 提供时校验 atom 均存在；
 *                  projections 提供时校验 consumes 的投影键都已注册；
 *                  guidelineRevision 提供时期望 manifest 声明同一版本）。
 */
export function validateWorkflowManifest(
  manifest: WorkflowManifest,
  options?: { atomNames?: ReadonlySet<string>; projections?: ReadonlySet<string>; guidelineRevision?: string },
): void {
  validateManifestHeader(manifest, options?.guidelineRevision)
  const ids = new Set<string>()
  const indexById = new Map(manifest.stages.map((stage, index) => [stage.id, index]))
  /** 已扫描阶段的选择类别；dependent 只允许依赖更早的 mandatory/analysis 阶段。 */
  const selectionKinds = new Map<string, StageSelection['kind']>()
  /** 已扫描到的审批门下标；随主循环累积，避免对稀疏数组再做一次投影。 */
  const gateIndices: number[] = []
  let stageIndex = -1
  // 用迭代器而非 `.entries()`：稀疏阶段数组的防御测试通过迭代器暴露阶段，
  // 按索引读取会把空洞当成缺失阶段。
  for (const stage of manifest.stages) {
    stageIndex += 1
    if (stage.atom === 'approval-gate') gateIndices.push(stageIndex)
    validateStageBasics(stage, ids)
    validateStageSelection(stage, ids, selectionKinds)
    if (stage.selection !== undefined) selectionKinds.set(stage.id, stage.selection.kind)
    validateStageConsumes(stage, ids, options?.projections)
    validateStageAtom(stage, options?.atomNames)
    validateStageRetry(stage, { ids, indexById, gateIndices, stageIndex, manifest })
  }
}

/**
 * manifest 头部：标识、名称、案件类型、指南版本、重试上限与阶段数组非空。
 * @param manifest - 待校验的工作流 manifest。
 * @param guidelineRevision - 部署期望的指南版本；缺省时只查声明本身。
 * @throws WorkflowError 当头部字段非法时。
 */
function validateManifestHeader(manifest: WorkflowManifest, guidelineRevision: string | undefined): void {
  if (!manifest.id.trim()) throw new WorkflowError('manifest.id 不能为空')
  if (!manifest.name.trim()) throw new WorkflowError('manifest.name 不能为空')
  if (!manifest.caseType.trim()) throw new WorkflowError('manifest.caseType 不能为空')
  validateGuidelineRevision(manifest, guidelineRevision)
  if (manifest.validation?.maxRetries !== undefined) {
    assertWorkflowRetryLimit(manifest.validation.maxRetries, `manifest ${manifest.id} 的 validation.maxRetries`)
  }
  if (!Array.isArray(manifest.stages) || manifest.stages.length === 0) {
    throw new WorkflowError('manifest.stages 必须至少包含一个阶段')
  }
}

/**
 * 阶段基础字段：id、策略、描述、atom 与 guidance。
 * @param stage - 待校验的阶段。
 * @param ids - 已扫描到的阶段 id；本阶段 id 校验通过后写入。
 * @throws WorkflowError 当基础字段非法或 id 重复时。
 */
function validateStageBasics(stage: WorkflowStage, ids: Set<string>): void {
  if (!stage.id.trim()) throw new WorkflowError('stage.id 不能为空')
  // `#` 是 consumes 的投影分隔符：允许出现在阶段 id 里，索引就不会报「前序阶段不存在」，
  // 运行时按投影去取值反而出错，属于最难查的一类。
  if (stage.id.includes('#')) throw new WorkflowError(`stage.id 不能包含 "#"（与 consumes 投影语法冲突）: ${stage.id}`)
  if (ids.has(stage.id)) throw new WorkflowError(`重复的阶段 id: ${stage.id}`)
  ids.add(stage.id)
  if (!isWorkflowStrategy(stage.strategy)) {
    throw new WorkflowError(`未知策略: ${String(stage.strategy)}（阶段 ${stage.id}）`)
  }
  if (!stage.description.trim()) throw new WorkflowError(`阶段 ${stage.id} 缺少描述`)
  if (stage.atom !== undefined && !stage.atom.trim()) {
    throw new WorkflowError(`阶段 ${stage.id} 的 atom 不能为空字符串`)
  }
  if (stage.guidance !== undefined && !stage.guidance.trim()) {
    throw new WorkflowError(`阶段 ${stage.id} 的 guidance 不能为空字符串`)
  }
}

/**
 * 阶段 consumes：条目语法、上游唯一性、前序约束与投影名册。
 * @param stage - 待校验的阶段。
 * @param ids - 已扫描到的阶段 id（含本阶段）。
 * @param projections - 已注册的投影键；缺省时只查语法。
 * @throws WorkflowError 当 consumes 非法时。
 */
function validateStageConsumes(
  stage: WorkflowStage,
  ids: ReadonlySet<string>,
  projections: ReadonlySet<string> | undefined,
): void {
  if (stage.consumes === undefined) return
  if (stage.consumes.length === 0) {
    throw new WorkflowError(`阶段 ${stage.id} 的 consumes 不能为空数组`)
  }
  // 去重按**上游阶段**判，不按条目字符串：`['s1', 's1#rows']` 是同一份产出取两遍，
  // 按字符串判会放过它，等于把同一段文本塞进提示词两次。
  const upstreamIds = new Set<string>()
  for (const entry of stage.consumes) {
    const { stageId: upstream, projection } = parseConsumeRef(entry)
    if (upstream === '') {
      throw new WorkflowError(`阶段 ${stage.id} 的 consumes 条目缺少阶段 id: ${entry}`)
    }
    if (projection !== undefined && projection.trim() === '') {
      throw new WorkflowError(`阶段 ${stage.id} 的 consumes 投影缺少投影名: ${entry}`)
    }
    if (upstreamIds.has(upstream)) {
      throw new WorkflowError(`阶段 ${stage.id} 的 consumes 有重复的阶段 id: ${upstream}`)
    }
    upstreamIds.add(upstream)
    // 只认此前已出现过的阶段：自身与后续阶段都还没有产出可拼入。
    if (upstream === stage.id || !ids.has(upstream)) {
      throw new WorkflowError(`阶段 ${stage.id} 的 consumes 引用了不存在或非前序的阶段: ${upstream}`)
    }
    if (projection !== undefined && projections !== undefined && !projections.has(entry)) {
      throw new WorkflowError(`阶段 ${stage.id} 的 consumes 引用了未注册的投影: ${entry}`)
    }
  }
}

/**
 * 阶段 atom：提供了 atom 名册时，声明的 atom 必须存在。
 * @param stage - 待校验的阶段。
 * @param atomNames - 已注册的 atom 名；缺省时不校验。
 * @throws WorkflowError 当 atom 未注册时。
 */
function validateStageAtom(stage: WorkflowStage, atomNames: ReadonlySet<string> | undefined): void {
  if (atomNames && stage.atom !== undefined && !atomNames.has(stage.atom)) {
    throw new WorkflowError(`阶段 ${stage.id} 声明了未知 atom: ${stage.atom}`)
  }
}

/** 回退校验所需的已扫描状态：阶段 id、下标、审批门与当前 manifest。 */
type RewindScanState = {
  readonly ids: ReadonlySet<string>
  readonly indexById: ReadonlyMap<string, number>
  readonly gateIndices: readonly number[]
  readonly stageIndex: number
  readonly manifest: WorkflowManifest
}

/**
 * 阶段 retry：触发条件、正则、回退目标、路由与重试上限。
 * @param stage - 待校验的阶段。
 * @param scan - 回退校验所需的已扫描状态。
 * @throws WorkflowError 当 retry 声明非法时。
 */
function validateStageRetry(stage: WorkflowStage, scan: RewindScanState): void {
  if (stage.retry === undefined) return
  const hasTextTrigger = stage.retry.whenOutputMatches !== undefined
  const hasRevisionTrigger = stage.retry.whenRevisionRequested === true
  if (!hasTextTrigger && !hasRevisionTrigger) {
    throw new WorkflowError(
      `阶段 ${stage.id} 的 retry 必须声明 whenOutputMatches 或 whenRevisionRequested: true`,
    )
  }
  if (stage.retry.whenOutputMatches !== undefined) {
    if (stage.retry.whenOutputMatches.trim() === '') {
      throw new WorkflowError(`阶段 ${stage.id} 的 retry.whenOutputMatches 不能为空`)
    }
    try {
      new RegExp(stage.retry.whenOutputMatches, 'i')
    } catch {
      throw new WorkflowError(`阶段 ${stage.id} 的 retry.whenOutputMatches 非法正则`)
    }
    if (hasNestedQuantifier(stage.retry.whenOutputMatches)) {
      throw new WorkflowError(`阶段 ${stage.id} 的 retry.whenOutputMatches 疑似灾难性回溯（嵌套或歧义量词）`)
    }
  }
  if (stage.retry.rewindTo !== undefined) {
    assertRewindTarget(stage, 'retry.rewindTo', stage.retry.rewindTo, scan)
  }
  if (stage.retry.routes !== undefined) {
    if (stage.retry.whenRevisionRequested !== true) {
      throw new WorkflowError(`阶段 ${stage.id} 的 retry.routes 只适用于 whenRevisionRequested: true`)
    }
    const entries = Object.entries(stage.retry.routes)
    if (entries.length === 0) {
      throw new WorkflowError(`阶段 ${stage.id} 的 retry.routes 不能为空`)
    }
    // 未命中路由的结构化信号会回落到 rewindTo；缺省目标会让这些信号无法定位。
    if (stage.retry.rewindTo === undefined) {
      throw new WorkflowError(`阶段 ${stage.id} 声明 retry.routes 时必须同时给出 retry.rewindTo`)
    }
    for (const [gapId, target] of entries) {
      if (gapId.trim() === '') {
        throw new WorkflowError(`阶段 ${stage.id} 的 retry.routes 含空 gapId`)
      }
      assertRewindTarget(stage, `retry.routes.${gapId}`, target, scan)
    }
  }
  assertWorkflowRetryLimit(stage.retry.maxRetries ?? 1, `阶段 ${stage.id} 的 retry.maxRetries`)
}

/**
 * 校验一个回退目标：存在、非自身、位于本阶段之前且不跨审批门。
 * 回退会重做已确认的产出，跨运行重跑无法保留新的确认状态。
 * @param stage - 声明回退的阶段。
 * @param label - 出错信息中的字段名（如 `retry.rewindTo`）。
 * @param target - 回退目标阶段 id。
 * @param scan - 回退校验所需的已扫描状态。
 * @throws WorkflowError 当目标不存在、指向自身、位于本阶段之后或跨过审批门时。
 */
function assertRewindTarget(
  stage: WorkflowStage,
  label: string,
  target: string,
  scan: RewindScanState,
): void {
  if (!scan.ids.has(target)) {
    throw new WorkflowError(`阶段 ${stage.id} 的 ${label} 指向不存在的阶段: ${target}`)
  }
  if (target === stage.id) {
    throw new WorkflowError(`阶段 ${stage.id} 的 ${label} 不能指向自身（无回退意义）`)
  }
  const rewindIndex = scan.indexById.get(target)
  const crossedGate = scan.gateIndices.find(index =>
    rewindIndex !== undefined && index > rewindIndex && index < scan.stageIndex)
  if (crossedGate !== undefined) {
    throw new WorkflowError(
      `阶段 ${stage.id} 的 ${label} 跨过审批门 ${scan.manifest.stages[crossedGate]?.id}：`
      + '回退会重做已确认的产出，跨运行重跑无法保留新的确认状态；请把审批门放到回退范围之外',
    )
  }
}

/**
 * Reject non-integers, negatives, and retry budgets beyond the shared manifest bound.
 * @param value - candidate retry count from a manifest or executor option.
 * @param label - field path used in the error message.
 */
export function assertWorkflowRetryLimit(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) throw new WorkflowError(`${label} 必须为非负整数`)
  if (!Number.isSafeInteger(value) || value > MAX_WORKFLOW_RETRIES) {
    throw new WorkflowError(`${label} 必须为 0 到 ${String(MAX_WORKFLOW_RETRIES)} 之间的安全整数（收到 ${String(value)}）`)
  }
}

/**
 * Check the manifest's declared guideline revision against the revision the
 * deployment expects. The cross-check is opt-in: without an expected revision
 * the declaration is only checked for a blank value.
 * @param manifest - the manifest under validation.
 * @param expected - the revision the deployment expects, when it states one.
 * @throws WorkflowError when the declaration is blank, missing under an expected
 *         revision, or different from it.
 */
function validateGuidelineRevision(manifest: WorkflowManifest, expected: string | undefined): void {
  const declared = manifest.guidelineRevision?.trim()
  if (manifest.guidelineRevision !== undefined && declared === '') {
    throw new WorkflowError(`manifest ${manifest.id} 的 guidelineRevision 不能为空字符串`)
  }
  if (expected === undefined) return
  if (expected.trim() === '') {
    throw new WorkflowError('guidelineRevision 期望版本不能为空字符串')
  }
  if (declared === undefined) {
    throw new WorkflowError(`manifest ${manifest.id} 未声明 guidelineRevision，当前指南版本为 ${expected}`)
  }
  if (declared !== expected) {
    throw new WorkflowError(`manifest ${manifest.id} 的 guidelineRevision（${declared}）与当前指南版本（${expected}）不一致`)
  }
}

/**
 * 校验阶段选择标注：analysis 的理由列表非空且无重复；dependent 只能依赖更早的
 * mandatory/analysis 阶段，且不允许链式依赖。
 * @param stage - 待校验的阶段。
 * @param priorIds - 已扫描到的前序阶段 id。
 * @param priorKinds - 前序阶段的选择类别。
 * @throws {WorkflowError} 当标注不满足上述约束时。
 */
function validateStageSelection(
  stage: WorkflowStage,
  priorIds: ReadonlySet<string>,
  priorKinds: ReadonlyMap<string, StageSelection['kind']>,
): void {
  const selection = stage.selection
  if (selection === undefined) return
  switch (selection.kind) {
    case 'mandatory':
      return
    case 'analysis':
      assertNonEmptyUniqueStrings(selection.requiresGrounds, `阶段 ${stage.id} 的 selection.requiresGrounds`)
      return
    case 'dependent':
      assertNonEmptyUniqueStrings(selection.requiresStages, `阶段 ${stage.id} 的 selection.requiresStages`)
      for (const target of selection.requiresStages) {
        if (target === stage.id) {
          throw new WorkflowError(`阶段 ${stage.id} 的 selection.requiresStages 不能指向自身`)
        }
        if (!priorIds.has(target)) {
          throw new WorkflowError(`阶段 ${stage.id} 的 selection.requiresStages 指向不存在或非前序的阶段: ${target}`)
        }
        if (priorKinds.get(target) === 'dependent') {
          throw new WorkflowError(`阶段 ${stage.id} 的 selection.requiresStages 不能依赖另一个 dependent 阶段: ${target}`)
        }
      }
      return
    default:
      assertNever(selection, `阶段 ${stage.id} 的 selection.kind`)
  }
}

/** 校验字符串数组非空、无空项、无重复。 */
function assertNonEmptyUniqueStrings(values: readonly string[], label: string): void {
  if (!Array.isArray(values) || values.length === 0) {
    throw new WorkflowError(`${label} 不能为空数组`)
  }
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new WorkflowError(`${label} 含空字符串`)
    }
    if (seen.has(value)) {
      throw new WorkflowError(`${label} 含重复项: ${value}`)
    }
    seen.add(value)
  }
}
