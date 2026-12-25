/**
 * 准备结果中的 CAD 来源字段，供工具响应与构建结果共用。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-evidence-fields
 */

import type { CadSourceEvidenceLevel, CadStateType } from '@deepseek-ai/dsh-patent-core'
import type { CadJsonSourceRef } from './cad-source-store.ts'

/** 准备结果里与 CAD 来源有关的字段。 */
export type PreparedCadEvidenceSource = {
  readonly sourceIntegrity: 'verified' | 'not_assessed' | 'failed'
  readonly evidenceLevel?: CadSourceEvidenceLevel
  readonly cadSourceRef?: CadJsonSourceRef
  readonly cadStateRef?: CadJsonSourceRef
  readonly cadStateType?: CadStateType
}

/**
 * 取出准备结果中的 CAD 来源字段。
 * @param prepared - 已求解的准备结果。
 * @returns 来源完整性及已存在的来源、状态字段。
 */
export function preparedCadEvidenceFields(prepared: PreparedCadEvidenceSource): PreparedCadEvidenceSource {
  return {
    sourceIntegrity: prepared.sourceIntegrity,
    ...(prepared.evidenceLevel === undefined ? {} : { evidenceLevel: prepared.evidenceLevel }),
    ...(prepared.cadSourceRef === undefined ? {} : { cadSourceRef: prepared.cadSourceRef }),
    ...(prepared.cadStateRef === undefined ? {} : { cadStateRef: prepared.cadStateRef }),
    ...(prepared.cadStateType === undefined ? {} : { cadStateType: prepared.cadStateType }),
  }
}
