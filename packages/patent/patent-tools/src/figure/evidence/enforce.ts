/**
 * 按输入通路强制证据：同一份 PDIR 在旧 JSON 通路只作提示，在 PDIR 通路
 * fail closed。
 *
 * 旧 JSON 通路（`figurePlanning: 'legacy'`）服务于草稿与存量案件迁移：缺证据、
 * 来源失败、语义未批都写成 `advisory`，对象照常进入可渲染集合。PDIR 通路
 * （`figurePlanning: 'ir'`）要求覆盖 `caseSemanticDigest` 的语义确认、逐对象证据
 * 与逐条来源完整性／语义支持结论；不满足的对象写入 `blocked`，渲染器不得绘制。
 *
 * 本模块只做判定，不写文件、不调用审批服务；语义确认由
 * {@link findSemanticApprovalProblem} 做本地一致性检查，证据结论来自 M2-3 的
 * {@link EvidenceCheckReport}。
 * @module @deepseek-ai/dsh-patent-tools/figure/evidence/enforce
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  EvidenceCheckReport,
  EvidenceObject,
  FigureCheckStatus,
  FigureFinding,
  PdirIssue,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { findSemanticApprovalProblem } from '../semantics/approval.ts'
import { listEvidenceObjects } from './check.ts'
import type { EvidenceObjectEntry } from './check.ts'

/** 部署的附图规划通路开关；`ir` 走 PDIR 通路。 */
export type FigurePlanningMode = 'legacy' | 'ir'

/** 证据强制的输入通路；由 `figurePlanning` 解析得到。 */
export type FigureInputPathway = 'legacy' | 'pdir'

/** 一个可以单独放行或阻断的图面对象。 */
export type FigureEvidenceObject = EvidenceObject

/** 逐对象证据强制的结果。 */
export type FigureEvidenceEnforcement = {
  /** 实际使用的输入通路。 */
  readonly pathway: FigureInputPathway
  /** 本次强制的四态结论；只有 `blocking` 发现会得到 `failed`。 */
  readonly status: FigureCheckStatus
  /** 强制过程产生的发现；旧 JSON 通路一律为 `advisory`。 */
  readonly findings: readonly FigureFinding[]
  /** PDIR 通路下不满足依据或语义要求的对象；旧 JSON 通路恒为空。 */
  readonly blocked: readonly FigureEvidenceObject[]
  /** 可以交给渲染器的对象；旧 JSON 通路包含全部对象。 */
  readonly renderable: readonly FigureEvidenceObject[]
}

/** 证据强制的输入。 */
export type FigureEvidenceEnforceInput = {
  /** 部署的 `figurePlanning` 开关。 */
  readonly planning: FigurePlanningMode
  /** 待出图的 PDIR-S；两条通路都读取它来确定对象与依据。 */
  readonly pdir: PdirSemantic
  /** M2-3 的逐对象证据检查；PDIR 通路缺省即 fail closed。 */
  readonly evidenceCheck?: EvidenceCheckReport
  /** 编译或抽取阶段登记的事项；PDIR 通路按 `severity` 处理。 */
  readonly issues?: readonly PdirIssue[]
}

/**
 * 把部署开关解析成输入通路。
 * @param planning - `figurePlanning` 的取值。
 * @returns 对应的证据强制通路。
 */
export function figureInputPathway(planning: FigurePlanningMode): FigureInputPathway {
  return planning === 'ir' ? 'pdir' : 'legacy'
}

/**
 * 按通路强制逐对象证据。
 *
 * 旧 JSON 通路把全部问题降为 `advisory`，对象继续渲染；PDIR 通路要求语义确认、
 * 逐对象证据与全部证据的 `passed` 来源完整性、`approved` 语义支持，否则阻断
 * 对应对象。没有逐对象证据检查时 PDIR 通路整体阻断，避免把未评估当成通过。
 * @param input - 规划开关、PDIR、证据检查与编译事项。
 * @returns 四态结论、发现、阻断对象与可渲染对象；顺序与 PDIR 遍历顺序一致。
 */
export function enforceFigureEvidence(input: FigureEvidenceEnforceInput): FigureEvidenceEnforcement {
  const pathway = figureInputPathway(input.planning)
  const legacy = pathway === 'legacy'
  const entries = listEvidenceObjects(input.pdir)
  const findings: FigureFinding[] = []
  const blockedKeys = new Set<string>()

  const semantic = findSemanticApprovalProblem(input.pdir)
  if (semantic !== undefined) {
    findings.push({
      check: 'semantic-approval',
      severity: legacy ? 'advisory' : 'blocking',
      message: semantic.message,
    })
    if (!legacy) blockAll(entries, blockedKeys)
  }

  for (const issue of input.issues ?? []) {
    findings.push({
      check: 'pdir-issue',
      severity: legacy ? 'advisory' : issue.severity,
      message: issue.message,
    })
    if (!legacy && issue.severity === 'blocking') blockIssue(issue, entries, blockedKeys)
  }

  if (!legacy && input.evidenceCheck === undefined) {
    findings.push({
      check: 'evidence-check-missing',
      severity: 'blocking',
      message: 'PDIR 通路缺少逐对象证据检查；来源完整性与语义支持未评估，不能出图',
    })
    blockAll(entries, blockedKeys)
  } else {
    const assessments = new Map(
      (input.evidenceCheck?.objects ?? []).map(entry => [objectKey(entry.object), entry.assessments]),
    )
    for (const entry of entries) {
      const key = objectKey(entry.object)
      if (entry.evidence.length === 0) {
        findings.push({
          check: 'evidence-missing',
          severity: legacy ? 'advisory' : 'blocking',
          message: `${entry.label} 没有证据；PDIR 通路不能据此出图`,
        })
        if (!legacy) blockedKeys.add(key)
        continue
      }
      const objectAssessments = assessments.get(key)
      if (objectAssessments === undefined) {
        if (legacy) continue
        findings.push({
          check: 'evidence-assessment-missing',
          severity: 'blocking',
          message: `${entry.label} 缺少逐对象证据评估；不能确认来源完整性与语义支持`,
        })
        blockedKeys.add(key)
        continue
      }
      const rejected = objectAssessments.filter(assessment =>
        assessment.sourceIntegrity !== 'passed' || assessment.semanticSupport !== 'approved')
      if (rejected.length === 0) continue
      const detail = rejected
        .map(assessment =>
          `${assessment.evidenceDigest.slice(0, 12)}（来源 ${assessment.sourceIntegrity}、语义 ${assessment.semanticSupport}）`)
        .join('；')
      findings.push({
        check: 'evidence-assessment',
        severity: legacy ? 'advisory' : 'blocking',
        message: `${entry.label} 的证据未通过强制：${detail}`,
      })
      if (!legacy) blockedKeys.add(key)
    }
  }

  const outcome: FigureCheckStatus = blockedKeys.size > 0
    ? 'failed'
    : entries.length === 0 ? 'not_applicable' : 'passed'
  return {
    pathway,
    status: aggregateFigureStatus([{ check: 'evidence-enforcement', status: outcome }], findings),
    findings,
    blocked: entries.filter(entry => blockedKeys.has(objectKey(entry.object))).map(entry => entry.object),
    renderable: entries.filter(entry => !blockedKeys.has(objectKey(entry.object))).map(entry => entry.object),
  }
}

/**
 * 阻断全部对象。
 * @param entries - 已收集的对象。
 * @param blocked - 累积的阻断键集合。
 */
function blockAll(
  entries: readonly EvidenceObjectEntry[],
  blocked: Set<string>,
): void {
  for (const entry of entries) blocked.add(objectKey(entry.object))
}

/**
 * 按事项定位阻断对象；定位不到对象时阻断全部对象。
 * @param issue - 编译或抽取事项。
 * @param entries - 已收集的对象。
 * @param blocked - 累积的阻断键集合。
 */
function blockIssue(
  issue: PdirIssue,
  entries: readonly EvidenceObjectEntry[],
  blocked: Set<string>,
): void {
  if (issue.componentId !== undefined) {
    blocked.add(objectKey({ kind: 'component', id: issue.componentId }))
    return
  }
  if (issue.relationId !== undefined) {
    blocked.add(objectKey({ kind: 'relation', id: issue.relationId }))
    return
  }
  if (issue.figureId !== undefined) {
    for (const entry of entries) {
      if (entry.figureId === issue.figureId) blocked.add(objectKey(entry.object))
    }
    return
  }
  blockAll(entries, blocked)
}

/**
 * 对象在阻断集合中的稳定键。
 * @param object - 图面对象。
 * @returns `<kind>:<id>` 形式的键。
 */
function objectKey(object: FigureEvidenceObject): string {
  return `${object.kind}:${String(object.id)}`
}
