/**
 * `verify_deliverable` tool: decide deterministically whether a case's
 * deliverable set is the one the case's main path shows.
 *
 * Two defects this decides, both seen in real drafting sessions: the case main
 * path still holds a superseded artifact while the rewrite sits in a subfolder
 * (the reader opens the main path and sees the old text), and a rendered
 * deliverable was produced before the inputs it is supposed to show. The tool
 * takes the paths, compares them byte for byte, orders them by mtime, and emits
 * a delivery manifest — the input hashes and mtimes a delivery report quotes.
 * @module @deepseek-ai/dsh-patent-document/tool/verify-deliverable
 */

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { checkDocumentCompliance, type ComplianceScope } from '../document/documentCompliance.ts'

/** One artifact as it exists in two places: the case main path and the delivered copy. */
export interface DeliverableArtifactInput {
  /** Role of the file, e.g. 「权利要求书」. */
  role: string
  /** Path a reader opens first (the case main path). */
  canonical_path: string
  /** Path this delivery ships. */
  delivered_path: string
}

/**
 * One instruction the delivery must account for, together with the files that
 * evidence it. The instructing party's own wording goes in `requirement` (not a
 * paraphrase), so the rendered checklist can be read against what was asked.
 */
interface DeliverableRequirementInput {
  /** The requirement in the instructing party's words (user instruction or case-file requirement). */
  requirement: string
  /** Files that evidence it; empty means no evidence was recorded for the requirement. */
  evidence: string[]
}

/** Input of the deliverable check. */
export interface VerifyDeliverableInput {
  /** Artifacts to reconcile, each pairing its case-main-path copy with the delivered copy. */
  artifacts: DeliverableArtifactInput[]
  /** Drawing files of this delivery, when the delivery ships drawings. */
  figures?: string[]
  /** Rendered deliverable (html/pdf) of this delivery, when one was produced. */
  rendered?: string
  /**
   * 渲染件为 HTML 时的文书合规检查范围：缺省 `external-filing`（对外文书，禁止内部工作记录）；
   * 内部记录模板（如内部无效分析意见）传 `internal-record`，只检查章节编号与证据编号。
   */
  compliance_scope?: ComplianceScope
  /** Requirements this delivery must account for, each with the files that evidence it. */
  requirements?: DeliverableRequirementInput[]
}

/** One file as the manifest records it. */
interface DeliverableFileRecord {
  /** Role of the artifact, or `附图`／`渲染件` for the auxiliary files. */
  role: string
  /** Absolute path this record was read from. */
  path: string
  /** SHA-256 of the file contents. */
  sha256: string
  /** Modification time in milliseconds since the epoch. */
  mtimeMs: number
}

/** One delivery defect. */
interface DeliverableViolation {
  rule: string
  severity: 'error'
  message: string
  suggestion?: string
}

/** One requirement's row in the rendered checklist. */
interface DeliverableRequirementResult {
  /** The requirement as given. */
  requirement: string
  /** Evidence files, as given. */
  evidence: string[]
  /**
   * 证据是否齐备：至少给出一份证据，且每个证据文件都存在。
   * 只核对文件存在性，不判断证据在语义上是否满足要求。
   */
  evidence_complete: boolean
}

/** Result of the deliverable check. */
export interface VerifyDeliverableOutput {
  passed: boolean
  /**
   * 交付清单：逐项记录交付版、附图、渲染件与证据文件的路径、SHA-256 与 mtime；
   * 案卷主路径只参与逐字节比对，不重复登记。
   */
  manifest: DeliverableFileRecord[]
  violations: DeliverableViolation[]
  /** One row per given requirement; absent when the caller gave none. */
  requirements?: DeliverableRequirementResult[]
}

/**
 * Largest file the check will hash. Deliverables are documents and drawings;
 * the cap keeps a model-supplied path such as `/dev/zero` or a huge sparse file
 * from exhausting memory during hashing.
 */
export const MAX_DELIVERABLE_FILE_BYTES = 64 * 1024 * 1024

/** Why a path could not be read as a deliverable. */
type FileRecordFault = 'missing' | 'not_file' | 'too_large'

/** One readable file's hash and mtime, or the reason it was rejected. */
type FileRecord =
  | { ok: true; sha256: string; mtimeMs: number }
  | { ok: false; fault: FileRecordFault }

/** Model-facing explanation of a rejected path. */
function faultMessage(fault: FileRecordFault): string {
  switch (fault) {
    case 'missing':
      return '路径不存在或不可读'
    case 'not_file':
      return '路径不是普通文件（目录、设备或管道不能作为交付件）'
    case 'too_large':
      return `超过 ${String(MAX_DELIVERABLE_FILE_BYTES)} 字节上限`
  }
}

/**
 * SHA-256 and mtime of one regular file.
 * @param path - the file to read.
 * @returns the record, or the reason the path is not a hashable deliverable.
 */
function readFileRecord(path: string): FileRecord {
  try {
    const stats = statSync(path)
    // Check the kind before reading: readFileSync on a character device or FIFO
    // never reaches EOF and would hang or exhaust memory.
    if (!stats.isFile()) return { ok: false, fault: 'not_file' }
    if (stats.size > MAX_DELIVERABLE_FILE_BYTES) return { ok: false, fault: 'too_large' }
    return {
      ok: true,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
      mtimeMs: stats.mtimeMs,
    }
  } catch {
    // A missing or unreadable path is reported as a violation by the caller, which names the role.
    return { ok: false, fault: 'missing' }
  }
}

/** First 12 hex characters of a digest, for readable messages. */
function short(sha256: string): string {
  return sha256.slice(0, 12)
}

/** One caller path and the absolute path it names under a session directory. */
interface LocatedPath {
  /** Path as the caller supplied it. */
  given: string
  /** Absolute path `given` names when resolved against the session directory. */
  resolved: string
}

/**
 * Resolve one caller path.
 * A relative path uses `cwd`. An absolute path stays absolute: the check reads
 * the files the caller named, including a copy that sits outside the session directory.
 * @param given - the path as supplied.
 * @param cwd - absolute directory relative paths resolve against.
 * @returns the supplied path and its absolute location.
 */
function locate(given: string, cwd: string): LocatedPath {
  return { given, resolved: resolve(cwd, given) }
}

/**
 * Text of a path in a violation. A relative path names the directory it was
 * resolved against, so a wrong session directory is not reported as a missing file.
 * @param located - the supplied path and its absolute location.
 * @param cwd - directory `located` was resolved against.
 * @returns the path text for a violation message.
 */
function pathText(located: LocatedPath, cwd: string): string {
  if (isAbsolute(located.given)) return located.given
  return `${located.given}（按会话目录 ${cwd} 解析为 ${located.resolved}）`
}

/**
 * Directory relative deliverable paths resolve against.
 * A call with an Agent uses that session's working directory, the same directory
 * `read` and `write` use. A call without an Agent uses the process directory.
 * @param ctx - plugin context. Absent only for a tool built without one.
 * @param exec - the current tool execution.
 * @returns the absolute directory.
 * @throws {@link ToolContextUnavailableError} `TOOL_CONTEXT_UNAVAILABLE` when the call
 *   has an Agent and no working-directory service is registered on `ctx`.
 */
export async function deliverableSessionDirectory(ctx: Context | undefined, exec: ToolRunContext): Promise<string> {
  if (exec.agent === undefined) return process.cwd()
  const working = ctx?.get('workingDirectory')
  if (working === undefined) {
    throw new ToolContextUnavailableError('verify_deliverable：当前会话没有 working-directory 服务，无法按会话目录解析相对路径')
  }
  return working.ensure(exec.agent, exec.signal)
}

/**
 * 渲染件路径是否为 HTML（扩展名 `.html` 或 `.htm`，忽略大小写）。
 * @param path - 渲染件路径。
 * @returns 扩展名为 HTML 时为 true。
 */
function isHtmlPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith('.html') || lower.endsWith('.htm')
}

/**
 * Reconcile the artifacts, then order the rendered deliverable against its inputs.
 * @param input - the artifact pairs, drawings, and rendered deliverable to check.
 * @param cwd - directory relative paths resolve against. Defaults to the process directory.
 * @returns whether the delivery is consistent, the file manifest, and the violations.
 */
export function verifyDeliverable(input: VerifyDeliverableInput, cwd: string = process.cwd()): VerifyDeliverableOutput {
  const manifest: DeliverableFileRecord[] = []
  const violations: DeliverableViolation[] = []
  const inputs: Array<{ label: string; path: string; mtimeMs: number }> = []

  if (input.artifacts.length === 0) {
    violations.push({
      rule: 'no_artifacts',
      severity: 'error',
      message: '未提供任何待核对的交付件',
      suggestion: '至少给出一组 artifacts（role + 案卷主路径 canonical_path + 交付版 delivered_path）',
    })
  }

  for (const artifact of input.artifacts) {
    const canonicalPath = locate(artifact.canonical_path, cwd)
    const deliveredPath = locate(artifact.delivered_path, cwd)
    const canonical = readFileRecord(canonicalPath.resolved)
    const delivered = readFileRecord(deliveredPath.resolved)
    const failArtifact = (fault: FileRecordFault, located: LocatedPath): void => {
      violations.push({
        rule: 'artifact_missing',
        severity: 'error',
        message: `${artifact.role}：${faultMessage(fault)} ${pathText(located, cwd)}`,
        suggestion: '核对路径；被取代的旧版应先归档再移出主路径，不要留一个打不开的引用',
      })
    }
    if (!canonical.ok) {
      failArtifact(canonical.fault, canonicalPath)
      continue
    }
    if (!delivered.ok) {
      failArtifact(delivered.fault, deliveredPath)
      continue
    }
    manifest.push({ role: artifact.role, path: deliveredPath.resolved, sha256: delivered.sha256, mtimeMs: delivered.mtimeMs })
    if (canonical.sha256 !== delivered.sha256) {
      violations.push({
        rule: 'artifact_mismatch',
        severity: 'error',
        message: `${artifact.role}：案卷主路径与交付版内容不一致（主路径 ${short(canonical.sha256)}、交付版 ${short(delivered.sha256)}）——读者打开主路径看到的不是本次交付版`,
        suggestion: '把交付版复制到主路径并归档旧版，使两处逐字节一致；不要只把新版写进子目录而让旧版留在主路径',
      })
    }
    inputs.push({ label: artifact.role, path: deliveredPath.resolved, mtimeMs: delivered.mtimeMs })
  }

  for (const figure of input.figures ?? []) {
    const located = locate(figure, cwd)
    const record = readFileRecord(located.resolved)
    if (!record.ok) {
      violations.push({
        rule: 'figure_missing',
        severity: 'error',
        message: `附图：${faultMessage(record.fault)} ${pathText(located, cwd)}`,
        suggestion: '核对附图路径；附图是交付件的一部分，缺图按未完成交付处理',
      })
      continue
    }
    manifest.push({ role: '附图', path: located.resolved, sha256: record.sha256, mtimeMs: record.mtimeMs })
    inputs.push({ label: '附图', path: located.resolved, mtimeMs: record.mtimeMs })
  }

  if (input.rendered !== undefined) {
    const located = locate(input.rendered, cwd)
    const rendered = readFileRecord(located.resolved)
    if (!rendered.ok) {
      violations.push({
        rule: 'rendered_missing',
        severity: 'error',
        message: `渲染件：${faultMessage(rendered.fault)} ${pathText(located, cwd)}`,
        suggestion: '核对渲染输出路径；交付报告要引用渲染件的指纹，缺件无法核对',
      })
    } else {
      manifest.push({ role: '渲染件', path: located.resolved, sha256: rendered.sha256, mtimeMs: rendered.mtimeMs })
      const newest = inputs.reduce<{ label: string; path: string; mtimeMs: number } | undefined>(
        (acc, entry) => (acc === undefined || entry.mtimeMs > acc.mtimeMs ? entry : acc),
        undefined,
      )
      if (newest !== undefined && rendered.mtimeMs < newest.mtimeMs) {
        violations.push({
          rule: 'render_order',
          severity: 'error',
          message: `渲染件早于其输入件：渲染件 ${new Date(rendered.mtimeMs).toISOString()} 早于 ${newest.label}（${newest.path}）${new Date(newest.mtimeMs).toISOString()}`,
          suggestion: '输入件定稿并冻结后再重新渲染，交付报告写明渲染晚于全部输入件',
        })
      }
      if (isHtmlPath(located.resolved)) {
        const html = readFileSync(located.resolved, 'utf8')
        for (const issue of checkDocumentCompliance(html, input.compliance_scope ?? 'external-filing')) {
          violations.push({
            rule: 'document_compliance',
            severity: 'error',
            message: `文书合规（${issue.rule}）：${issue.message}`,
            suggestion: '按合规问题修正草案或模板后重新渲染，再交付',
          })
        }
      }
    }
  }

  const requirements = checkRequirements(input.requirements ?? [], manifest, violations, cwd)
  return {
    passed: violations.length === 0,
    manifest,
    violations,
    ...(input.requirements === undefined ? {} : { requirements }),
  }
}

/**
 * Check the requirement checklist: a requirement with no evidence, or with an
 * evidence file that does not exist, fails the delivery. The rows are what the
 * delivery report quotes, so the check reports them even when nothing is wrong.
 * @param given - the requirements as supplied.
 * @param manifest - the manifest to append the evidence files to (same resolved path recorded once).
 * @param violations - the violation list to append to.
 * @param cwd - directory relative evidence paths resolve against.
 * @returns one row per requirement.
 */
function checkRequirements(
  given: readonly DeliverableRequirementInput[],
  manifest: DeliverableFileRecord[],
  violations: DeliverableViolation[],
  cwd: string,
): DeliverableRequirementResult[] {
  const recorded = new Set(manifest.map(record => record.path))
  return given.map((entry) => {
    let evidenceComplete = entry.evidence.length > 0
    if (entry.evidence.length === 0) {
      violations.push({
        rule: 'requirement_without_evidence',
        severity: 'error',
        message: `要求「${entry.requirement}」没有给出任何证据文件`,
        suggestion: '为每条要求给出可复查的证据（校验工具输出的结论、成品文件、报告小节）；拿不出证据的要求按证据不齐处理，不得用「已按要求复核」这类概括句替代',
      })
    }
    for (const path of entry.evidence) {
      const located = locate(path, cwd)
      const record = readFileRecord(located.resolved)
      if (!record.ok) {
        evidenceComplete = false
        violations.push({
          rule: 'requirement_evidence_missing',
          severity: 'error',
          message: `要求「${entry.requirement}」的证据文件${faultMessage(record.fault)}：${pathText(located, cwd)}`,
          suggestion: '先产出该证据再交付；路径写错时改成实际文件',
        })
        continue
      }
      if (recorded.has(located.resolved)) continue
      recorded.add(located.resolved)
      manifest.push({ role: '证据', path: located.resolved, sha256: record.sha256, mtimeMs: record.mtimeMs })
    }
    return { requirement: entry.requirement, evidence: [...entry.evidence], evidence_complete: evidenceComplete }
  })
}

/**
 * Render the check result into model-facing prose: the manifest first, then the defeats.
 * @param value - the deliverable check result.
 * @returns the rendered Markdown text.
 */
export function renderDeliverableResult(value: VerifyDeliverableOutput): string {
  const lines = [`交付件核对：${value.passed ? '通过' : '未通过'}（读取 ${value.manifest.length} 个文件）`]
  if (value.manifest.length > 0) {
    lines.push('', '## 交付清单', ...value.manifest.map(m => `- [${m.role}] ${m.path} sha256=${m.sha256} mtime=${new Date(m.mtimeMs).toISOString()}`))
  }
  if (value.requirements !== undefined && value.requirements.length > 0) {
    lines.push(
      '',
      '## 用户要求逐条核对',
      ...value.requirements.map(row =>
        `- [${row.evidence_complete ? '证据齐备' : '证据不齐'}] ${row.requirement}${row.evidence.length === 0 ? '（无证据）' : ` → 证据：${row.evidence.join('、')}`}`),
    )
  }
  if (value.violations.length > 0) {
    lines.push('', '## 违规项')
    for (const v of value.violations) {
      lines.push(`- [${v.severity}] ${v.message}`, ...(v.suggestion === undefined ? [] : [`  → ${v.suggestion}`]))
    }
  }
  return lines.join('\n')
}

const DESCRIPTION = [
  '核对交付件与案卷主路径的一致性并输出交付清单（确定性规则，无 LLM 调用）。',
  '- 逐字节比对每件申请文件的案卷主路径与交付版：不一致即报错——读者打开主路径必须看到本次交付版，旧版要先归档',
  '- 记录每件的 SHA-256 与 mtime，供交付报告引用',
  '- 给定渲染件时，核对渲染晚于全部输入件（文本与附图），交付时序倒挂即报错',
  '- 给定 rendered 为 HTML 时，按 compliance_scope 做文书合规检查（章节编号、内部工作记录、证据与修改对照、空表），命中即计为违规；缺省 external-filing，内部记录模板传 internal-record',
  '- 给定 requirements 时逐条核对证据是否齐备：每条要求必须给出证据文件，缺证据或证据文件不存在即报错，并把证据清单随结果返回（只核对证据文件存在性，不判断证据在语义上是否满足要求；交付报告直接引用核对表，不要用「已按要求复核」这类概括句代替）',
  '- 相对路径按当前会话工作目录解析（与 read、write 相同）；绝对路径按原样读取。相对路径读不到时，违规项写明本次使用的会话目录',
  '',
  '用法：交付前调用。传 artifacts（role + canonical_path + delivered_path 一组或多组），有附图传 figures，有渲染件传 rendered（HTML 渲染件按 compliance_scope 检查文书合规，缺省 external-filing），有用户或案卷要求时传 requirements（requirement 用指令原话 + evidence 文件路径）；返回 passed、manifest、requirements 核对表与 violations，未通过不得交付。',
].join('\n')

const VIOLATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rule: { type: 'string', required: true },
    severity: { type: 'string', required: true, enum: ['error'] },
    message: { type: 'string', required: true },
    suggestion: { type: 'string' },
  },
} as const

/**
 * Build the `verify_deliverable` tool.
 * Reads are plain filesystem reads. A call with an Agent resolves paths against
 * that session's working directory, including when every path is absolute.
 * A call without an Agent resolves relative paths against the process directory.
 * @param ctx - plugin context. An Agent call requires `workingDirectory` on `ctx`
 *   and fails with {@link ToolContextUnavailableError} when it is absent.
 *   Omit `ctx` only for a call that has no Agent.
 * @returns a registry-ready tool definition.
 */
export function createVerifyDeliverableTool(ctx?: Context): ToolDefinition {
  return defineTool({
    name: 'verify_deliverable',
    description: DESCRIPTION,
    parameters: {
      artifacts: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            role: { type: 'string', required: true, description: '文件角色，如「权利要求书」' },
            canonical_path: { type: 'string', required: true, description: '案卷主路径（读者优先打开的那份）' },
            delivered_path: { type: 'string', required: true, description: '本次交付版路径' },
          },
        },
        description: '待核对的一组或多组申请文件（主路径 ↔ 交付版）',
      },
      figures: { type: 'array', items: { type: 'string' }, description: '本次交付的附图文件路径（可选）' },
      rendered: { type: 'string', description: '本次交付的渲染件路径（可选；给定后核对渲染晚于全部输入件，HTML 渲染件另按合规范围检查文书合规）' },
      compliance_scope: {
        type: 'string',
        enum: ['external-filing', 'internal-record'] as const,
        description: 'rendered 为 HTML 时的文书合规检查范围：external-filing（缺省，禁止内部工作记录）；内部记录模板传 internal-record（只查章节编号与证据编号）',
      },
      requirements: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            requirement: { type: 'string', required: true, description: '用户或案卷要求的原话（不要转述）' },
            evidence: { type: 'array', required: true, items: { type: 'string' }, description: '该要求的证据文件路径（工具结论、成品文件等）；留空即按证据不齐报错' },
          },
        },
        description: '本次交付必须交代的每条要求及其证据（可选）；给出后随结果返回逐条核对表（只核对证据文件存在性，不判断语义满足）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          passed: { type: 'boolean', required: true },
          manifest: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                role: { type: 'string', required: true },
                path: { type: 'string', required: true },
                sha256: { type: 'string', required: true },
                mtimeMs: { type: 'number', required: true },
              },
            },
          },
          violations: { type: 'array', required: true, items: VIOLATION_SCHEMA },
          requirements: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                requirement: { type: 'string', required: true },
                evidence: { type: 'array', required: true, items: { type: 'string' } },
                evidence_complete: { type: 'boolean', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderDeliverableResult(value) }],
    },
    async execute(args, exec) {
      return verifyDeliverable(args, await deliverableSessionDirectory(ctx, exec))
    },
  })
}
