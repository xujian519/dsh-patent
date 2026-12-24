/**
 * CAD 准入豁免记录的不可变资源存储。
 *
 * 记录与审批 receipt 分开保存：这里只写入 canonical 豁免正文，是否授权由
 * `cad-admission-waiver` receipt 校验决定。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-waiver-store
 */

import { canonicalJson, parseCadAdmissionWaiverJson, serializeCadAdmissionWaiver, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CadAdmissionWaiver, CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import { putCadResource, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'
import type { CadJsonSourceRef } from './cad-source-store.ts'

const TOOL = 'cad_waiver_store'

/**
 * 写入一份已校验豁免记录。
 * @param input - 案卷、作用域与 canonical 豁免记录。
 * @returns 可重读的不可变 CAD 豁免记录引用。
 */
export async function persistCadAdmissionWaiver(input: {
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly waiver: CadAdmissionWaiver
}): Promise<CadJsonSourceRef> {
  let source: string
  try {
    source = serializeCadAdmissionWaiver(input.waiver)
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', error instanceof Error ? error.message : String(error), { tool: TOOL })
  }
  if (canonicalJson(input.waiver.scope) !== canonicalJson(input.scope)) {
    throw new PatentToolError('invalid_tool_input', '豁免记录作用域与当前写入作用域不符', { tool: TOOL })
  }
  const digest = sha256Hex(source)
  let stored: Awaited<ReturnType<typeof putCadResource>>
  try {
    stored = await putCadResource(input.caseDir, input.scope, 'cad_admission_waiver', source)
  } catch (error) {
    throw new PatentToolError('tool_execution_failed', `CAD 豁免记录写入失败：${error instanceof Error ? error.message : String(error)}`, { tool: TOOL })
  }
  if (stored.digest !== digest || stored.ref !== `cad_admission_waiver@${digest}`) {
    throw new PatentToolError('file_conflict', 'CAD 豁免记录写入回执与 canonical 正文摘要不符', { tool: TOOL })
  }
  return { ref: stored.ref, sha256: digest, mediaType: 'application/json' }
}

/**
 * 重读并核验一份不可变豁免记录。
 * @param input - 案卷、作用域与豁免记录引用。
 * @returns 已校验的豁免记录。
 */
export async function loadCadAdmissionWaiver(input: {
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly ref: CadJsonSourceRef
}): Promise<CadAdmissionWaiver> {
  let source: string
  try {
    source = (await readCadResource(input.caseDir, input.scope, input.ref.ref)).text
  } catch {
    throw new PatentToolError('file_not_found', `无法读取 CAD 豁免记录 ${input.ref.ref}`, { tool: TOOL })
  }
  if (sha256Hex(source) !== input.ref.sha256) {
    throw new PatentToolError('file_conflict', `CAD 豁免记录 ${input.ref.ref} 正文摘要不符`, { tool: TOOL })
  }
  let waiver: CadAdmissionWaiver
  try {
    waiver = parseCadAdmissionWaiverJson(source)
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', error instanceof Error ? error.message : String(error), { tool: TOOL })
  }
  if (canonicalJson(waiver.scope) !== canonicalJson(input.scope)) {
    throw new PatentToolError('invalid_tool_input', 'CAD 豁免记录作用域与当前请求不符', { tool: TOOL })
  }
  return waiver
}
