/**
 * 正式附图构建的 CAD 来源门禁。
 *
 * 完整性错误（清单、文件或跨引用不一致）始终阻断；门禁只决定有效的
 * `export-only` 证据在正式构建中是接受、警告还是阻断。预览工具不使用本门禁。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-source-gate
 */

import type { CadSourceEvidenceLevel } from '@deepseek-ai/dsh-patent-core'
import type { CadSourceIntegrity } from './artifact-build.ts'

/** 正式构建的来源门禁档位。 */
export type CadSourceGateMode = 'off' | 'warning' | 'error'

/** 门禁产生的一条非完整性发现。 */
export type CadSourceGateFinding = {
  readonly severity: 'warning' | 'blocking'
  readonly message: string
}

/** 一次来源门禁评估输入。 */
export type CadSourceGateInput = {
  readonly gate: CadSourceGateMode
  readonly sourceIntegrity: CadSourceIntegrity
  readonly evidenceLevel?: CadSourceEvidenceLevel
  /** 来源清单声明的限制说明。 */
  readonly limitations?: readonly string[]
}

/**
 * 评估来源门禁并返回警告或阻断发现。
 * @param input - 门禁档位、完整性、证据水平与来源限制。
 * @returns 应写入 prepare issues 或阻断 build 的发现；无发现时为空数组。
 */
export function evaluateCadSourceGate(input: CadSourceGateInput): readonly CadSourceGateFinding[] {
  if (input.sourceIntegrity === 'failed') {
    return [{ severity: 'blocking', message: 'CAD 来源完整性失败：清单或文件摘要不一致，任何门禁档位都禁止构建' }]
  }
  if (input.sourceIntegrity === 'not_assessed') return []
  if (input.evidenceLevel === undefined) {
    return [{ severity: 'blocking', message: 'CAD 来源完整性已核验但缺少 evidenceLevel，不能进入正式构建' }]
  }
  const findings: CadSourceGateFinding[] = (input.limitations ?? [])
    .map(limitation => ({ severity: 'warning' as const, message: `CAD 来源限制：${limitation}` }))
  if (input.evidenceLevel === 'export-only') {
    if (input.gate === 'warning') {
      findings.push({
        severity: 'warning',
        message: 'CAD 来源为 export-only：不能从此包重建建模过程，warning 档仅记录警告',
      })
    } else if (input.gate === 'error') {
      findings.push({
        severity: 'blocking',
        message: 'CAD 来源为 export-only：error 档要求可从建模源重建，拒绝正式构建',
      })
    }
  }
  return findings
}
