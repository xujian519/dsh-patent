/**
 * 逐对象证据检查：把 PDIR 的部件、关系、视图与标注转成验收记录里的
 * `evidenceCheck`。
 *
 * 每条证据同时记录三项独立事实：排除 `confirmationReceiptRef` 的
 * `evidenceDigest`、确定性来源完整性结论与语义支持结论。来源完整性由本模块
 * 重读原文计算；语义支持只接受调用方注入的审批结论，未注入时记
 * `not_assessed`，不从证据字段自行推断。
 *
 * 本模块不写验收文件，也不判断对象的语义是否正确；它产出
 * {@link EvidenceCheckReport}，由验收写盘与成文重算共用。
 * @module @deepseek-ai/dsh-patent-tools/figure/evidence/check
 */

import {
  aggregateFigureStatus,
  evidenceDigest,
} from '@deepseek-ai/dsh-patent-core'
import type {
  EvidenceAssessment,
  EvidenceCheckReport,
  EvidenceObject,
  EvidenceObjectAssessment,
  EvidenceRef,
  FigureAssessmentIssue,
  FigureCheckStatus,
  FigureFinding,
  FigureId,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import { verifyEvidenceSource } from './source-integrity.ts'
import type { SourceContentReader } from './source-integrity.ts'

/** 一条证据的语义审批结论；由审批通道给出，缺省为 `not_assessed`。 */
export type EvidenceSemanticAssessment = {
  /** 审批通道对“原文是否支持该对象”的结论。 */
  readonly semanticSupport: EvidenceAssessment['semanticSupport']
  /** 覆盖同一 `caseId + evidenceDigest` 的 `evidence-confirmation` receipt。 */
  readonly approvalReceiptRef?: string
}

/**
 * 逐条证据的语义支持评估。
 *
 * 实现必须校验 receipt 的签发者、案件与摘要后再回答；返回 `approved` 而未经
 * 校验会绕过 M2-6 的语义审批门禁。
 */
export type EvidenceSemanticAssessor = (
  evidence: EvidenceRef,
  digest: string,
) => Promise<EvidenceSemanticAssessment>

/** 逐对象证据检查的输入。 */
export type EvidenceCheckInput = {
  /** 待检查的 PDIR-S；只读取对象与证据，不读取坐标层。 */
  readonly pdir: PdirSemantic
  /** 重读 `sourceContent` 的读取器；省略时来源完整性为 `not_assessed`。 */
  readonly read?: SourceContentReader
  /** 语义支持评估；省略时全部记 `not_assessed`。 */
  readonly assessSemantics?: EvidenceSemanticAssessor
}

/** 一个待检查对象及其显示标签；视图与标注带所属图 id。 */
export type EvidenceObjectEntry = {
  readonly object: EvidenceObject
  readonly label: string
  readonly evidence: readonly EvidenceRef[]
  readonly figureId?: FigureId
}

/**
 * 构造逐对象证据检查。
 * @param input - PDIR、来源读取器与可选语义评估。
 * @returns 带逐对象明细、发现与四态结论的证据检查报告。
 */
export async function buildEvidenceCheck(input: EvidenceCheckInput): Promise<EvidenceCheckReport> {
  const findings: FigureFinding[] = []
  const assessmentIssues: FigureAssessmentIssue[] = []
  const objects: EvidenceObjectAssessment[] = []
  let evidenceCount = 0
  let passedCount = 0
  let failedCount = 0
  let unassessedCount = 0
  let missingEvidence = false

  for (const entry of listEvidenceObjects(input.pdir)) {
    if (entry.evidence.length === 0) {
      missingEvidence = true
      assessmentIssues.push({
        code: 'missing-evidence',
        check: 'evidence-check',
        message: `${entry.label} 没有证据；PDIR 通路不能据此出图`,
      })
    }
    const assessments: EvidenceAssessment[] = []
    for (const evidence of entry.evidence) {
      evidenceCount += 1
      const digest = evidenceDigest(evidence)
      const source = verifyEvidenceSource(evidence, input.read)
      const semantic = input.assessSemantics === undefined
        ? { semanticSupport: 'not_assessed' as const }
        : await input.assessSemantics(evidence, digest)
      const failed = source.sourceIntegrity === 'failed' || semantic.semanticSupport === 'rejected'
      const incomplete = !failed
        && (source.sourceIntegrity !== 'passed' || semantic.semanticSupport !== 'approved')
      if (failed) failedCount += 1
      else if (incomplete) unassessedCount += 1
      else passedCount += 1
      assessments.push({
        evidenceDigest: digest,
        sourceIntegrity: source.sourceIntegrity,
        semanticSupport: semantic.semanticSupport,
        ...(semantic.approvalReceiptRef === undefined ? {} : { approvalReceiptRef: semantic.approvalReceiptRef }),
      })
      if (source.sourceIntegrity === 'failed') {
        findings.push({
          check: 'evidence-source',
          severity: 'blocking',
          message: `${entry.label} 的证据来源完整性失败：${source.findings.map(finding => finding.message).join('；')}`,
        })
      } else if (source.sourceIntegrity === 'not_assessed') {
        assessmentIssues.push({
          code: 'source-not-assessed',
          check: 'evidence-check',
          message: `${entry.label} 的证据来源完整性未评估：${source.findings.map(finding => finding.message).join('；')}`,
        })
      }
      if (semantic.semanticSupport === 'rejected') {
        findings.push({
          check: 'evidence-semantic',
          severity: 'blocking',
          message: `${entry.label} 的语义审批拒绝该证据`,
        })
      } else if (semantic.semanticSupport !== 'approved') {
        assessmentIssues.push({
          code: 'semantic-not-approved',
          check: 'evidence-check',
          message: `${entry.label} 的语义支持为 ${semantic.semanticSupport}`,
        })
      }
    }
    objects.push({ object: entry.object, assessments })
  }

  const status = evidenceStatus({
    failed: findings.some(finding => finding.severity === 'blocking'),
    objectCount: objects.length,
    incomplete: missingEvidence || unassessedCount > 0,
  })
  return {
    status: aggregateFigureStatus([{ check: 'evidence-check', status }], findings),
    findings,
    assessmentIssues,
    objects,
    summary: `证据检查：${String(objects.length)} 个对象、${String(evidenceCount)} 条证据，`
      + `${String(passedCount)} 条通过、${String(failedCount)} 条失败、${String(unassessedCount)} 条未评估。`,
  }
}

/**
 * 按对象类型收集待检查对象；图按图号排序，其余保持文档顺序。
 * @param pdir - PDIR-S。
 * @returns 部件、关系、视图与标注的确定性序列。
 */
export function listEvidenceObjects(pdir: PdirSemantic): EvidenceObjectEntry[] {
  const objects: EvidenceObjectEntry[] = []
  for (const component of pdir.document.components) {
    objects.push({
      object: { kind: 'component', id: component.id },
      label: `部件 ${component.id}`,
      evidence: component.evidence,
    })
  }
  for (const relation of pdir.document.relations) {
    objects.push({
      object: { kind: 'relation', id: relation.id },
      label: `关系 ${relation.id}`,
      evidence: relation.evidence,
    })
  }
  const figures = [...pdir.figures].sort((left, right) => left.number - right.number)
  for (const figure of figures) {
    for (const view of figure.views) {
      objects.push({
        object: { kind: 'view', id: view.id },
        label: `图 ${String(figure.number)} 视图 ${view.id}`,
        evidence: view.evidence,
        figureId: figure.id,
      })
    }
    for (const annotation of figure.annotations) {
      objects.push({
        object: { kind: 'annotation', id: annotation.id },
        label: `图 ${String(figure.number)} 标注 ${annotation.id}`,
        evidence: annotation.evidence,
        figureId: figure.id,
      })
    }
  }
  return objects
}

/**
 * 汇总证据检查的四态。
 * @param input - 是否存在阻断发现、对象数量与是否有未完成评估。
 * @returns 逐对象证据检查的状态。
 */
function evidenceStatus(input: {
  readonly failed: boolean
  readonly objectCount: number
  readonly incomplete: boolean
}): FigureCheckStatus {
  if (input.failed) return 'failed'
  if (input.objectCount === 0) return 'not_applicable'
  return input.incomplete ? 'not_assessed' : 'passed'
}
