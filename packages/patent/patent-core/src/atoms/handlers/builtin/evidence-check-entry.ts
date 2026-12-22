/**
 * evidence-check 逐条判定：证据形式、公开日、内容完整性与举证期限核对。
 *
 * 各形式属性独立检查，不按单一分类短路；违规项分阻断/提示，需要补充输入或人工
 * 核实的事项列入待核。录入错误以 error 返回，由执行器统一降级。
 */

import { CONTENT_HASH_PREFIX, contentHash } from '../../../evidence/receipt.ts'
import {
  CLAIM_FIELDS,
  GROUND_FIELDS,
  JUSTIFICATION_FIELDS,
  PUBLICATION_FIELDS,
  SUBMITTED_FIELDS,
  firstText,
  firstTextRaw,
  hasIdentity,
  readBoolean,
  readDate,
  readRefs,
  type EvidenceForms,
} from './evidence-check-fields.ts'
import { type ResolvedDeadline, type ResolvedReference } from './evidence-check-time.ts'

/** 违规严重度：阻断项使 `evidence_check_passed` 为 false，提示项只报告。 */
export type EvidenceCheckSeverity = 'block' | 'warn'

/** 单条证据的违规项。 */
export type EvidenceCheckViolation = {
  /** 稳定规则代码（EVID-*）。 */
  code: string
  /** 阻断或提示。 */
  severity: EvidenceCheckSeverity
  /** 证据标签（证据1、证据2……）。 */
  label: string
  /** 可复核的中文说明。 */
  message: string
}

/** 需要补充输入或人工核实、尚不能判定的事项。 */
export type EvidenceCheckPending = {
  /** 稳定规则代码（EVID-*）。 */
  code: string
  /** 证据标签；清单级事项用 `-`。 */
  label: string
  /** 可复核的中文说明。 */
  message: string
}

/** 合法的 A24 宽限期标注。 */
const A24_EXCEPTIONS = new Set(['A24.1', 'A24.2', 'A24.3', 'A24.4'])

/** SHA-256 十六进制摘要（64 位）。 */
const SHA256_HEX = /^[0-9a-f]{64}$/iu

/** 旧版内建哈希（FNV-1a 32 位）的十六进制形态，仅用于兼容校验。 */
const LEGACY_FNV_HEX = /^[0-9a-f]{1,8}$/iu

/** 单条证据的读取上下文。 */
export type EntryContext = {
  record: Record<string, unknown>
  label: string
  index: number
  forms: EvidenceForms
}

/** 单条证据的核对结果。 */
export type EntryResult = {
  violations: EvidenceCheckViolation[]
  pending: EvidenceCheckPending[]
  error?: string
}

function violation(
  ctx: EntryContext,
  code: string,
  severity: EvidenceCheckSeverity,
  message: string,
): EvidenceCheckViolation {
  return { code, severity, label: ctx.label, message }
}

function pending(ctx: EntryContext, code: string, message: string): EvidenceCheckPending {
  return { code, label: ctx.label, message }
}

/**
 * 核对单条证据的形式、公开日与关联性。举证期限由调用方统一核对。
 * @param ctx - 证据读取上下文。
 * @param reference - 现有技术截止日。
 * @returns 违规项、待核项或录入错误。
 */
export function checkEntry(ctx: EntryContext, reference: ResolvedReference): EntryResult {
  const { record, forms } = ctx
  const violations: EvidenceCheckViolation[] = []
  const pendingItems: EvidenceCheckPending[] = []

  if (!hasIdentity(record)) {
    violations.push(
      violation(ctx, 'EVID-FORM-IDENTITY', 'block', '证据没有可识别的名称或来源，无法定位与核对'),
    )
  }

  if (forms.foreignLanguage) {
    const translated = readBoolean(record, 'translated')
    if (translated.error !== undefined) return { violations, pending: pendingItems, error: translated.error }
    const translationText = firstText(record, ['translation', 'translationText'])
    if (translated.value === false) {
      violations.push(
        violation(ctx, 'EVID-FORM-TRANSLATION', 'block', '外文证据未附中文译本；未提交译文的，该证据视为未提交'),
      )
    } else if (translated.value === undefined && translationText === undefined) {
      pendingItems.push(pending(ctx, 'EVID-FORM-TRANSLATION', '外文证据未说明是否附中文译本，需补充确认'))
    }
  }

  if (forms.overseas) {
    const notarized = readBoolean(record, 'notarized')
    if (notarized.error !== undefined) return { violations, pending: pendingItems, error: notarized.error }
    const legalized = readBoolean(record, 'legalized')
    if (legalized.error !== undefined) return { violations, pending: pendingItems, error: legalized.error }
    const notarizedExempt = record.notarizedExempt === true
    const legalizedExempt = record.legalizedExempt === true
    if (!notarizedExempt) {
      if (notarized.value === false) {
        violations.push(
          violation(ctx, 'EVID-FORM-NOTARIZATION', 'warn', '域外证据未办理公证，需在指定期限内补正；公开出版物等法定免除情形除外'),
        )
      } else if (notarized.value === undefined) {
        pendingItems.push(pending(ctx, 'EVID-FORM-NOTARIZATION', '域外证据未说明是否已公证，需补充确认'))
      }
    }
    if (!legalizedExempt) {
      if (legalized.value === false) {
        violations.push(
          violation(ctx, 'EVID-FORM-LEGALIZATION', 'warn', '域外证据未办理认证，需在指定期限内补正；条约或法定免除情形除外'),
        )
      } else if (legalized.value === undefined) {
        pendingItems.push(pending(ctx, 'EVID-FORM-LEGALIZATION', '域外证据未说明是否已认证，需补充确认'))
      }
    }
  }

  if (forms.witness) {
    if (firstText(record, ['witness', 'witnessName']) === undefined) {
      violations.push(violation(ctx, 'EVID-FORM-WITNESS', 'block', '证人证言未载明证人身份，无法核对作证资格'))
    }
    const disclosed = readBoolean(record, 'witnessDisclosed')
    if (disclosed.error !== undefined) return { violations, pending: pendingItems, error: disclosed.error }
    if (disclosed.value === false) {
      violations.push(
        violation(ctx, 'EVID-FORM-WITNESS-INTEREST', 'warn', '证人未披露与案件的利害关系，证言可信度需进一步审查'),
      )
    }
  }

  if (forms.priorArt) {
    const publication = readDate(record, PUBLICATION_FIELDS, true)
    if ('error' in publication) return { violations, pending: pendingItems, error: publication.error }
    if ('missing' in publication) {
      pendingItems.push(pending(ctx, 'EVID-TIME-PUBLICATION-DATE', '现有技术证据缺少公开日，无法判断是否构成现有技术'))
    } else if ('date' in reference) {
      if (publication.date.getTime() >= reference.date.getTime()) {
        const a24 = firstText(record, ['a24Exception'])
        if (a24 !== undefined && A24_EXCEPTIONS.has(a24)) {
          violations.push(
            violation(
              ctx,
              'EVID-TIME-A24',
              'warn',
              `公开日 ${publication.text} 不早于截止日 ${reference.text}，但标注 ${a24} 宽限期；宽限期是否适用由时间基准/检索过滤另行核验`,
            ),
          )
        } else {
          violations.push(
            violation(
              ctx,
              'EVID-TIME-NOT-PRIOR-ART',
              'block',
              `公开日 ${publication.text} 不早于现有技术截止日 ${reference.text}，不构成现有技术（A22.5）`,
            ),
          )
        }
      }
    } else {
      pendingItems.push(
        pending(ctx, 'EVID-TIME-REFERENCE', '缺少申请日/优先权日，公开日是否早于现有技术截止日未评估'),
      )
    }
  }

  if (forms.electronic) {
    pendingItems.push(
      pending(
        ctx,
        'EVID-FORM-ELECTRONIC',
        '电子数据形式要件（原始载体、提取过程、完整性校验）需人工核验',
      ),
    )
  }

  const integrity = checkIntegrity(ctx)
  violations.push(...integrity.violations)
  pendingItems.push(...integrity.pending)

  const grounds = readRefs(record, GROUND_FIELDS)
  const claims = readRefs(record, CLAIM_FIELDS)
  if (grounds.length === 0 && claims.length === 0) {
    violations.push(
      violation(ctx, 'EVID-RELEVANCE-UNLINKED', 'warn', '未说明证据所依据的无效/复审理由或关联的权利要求，关联性无法确认'),
    )
  }

  return { violations, pending: pendingItems }
}

/**
 * 旧版内建哈希（FNV-1a 32 位）；只为校验既有证据保留，新哈希一律用 SHA-256。
 * @param text - 待哈希的原文。
 * @returns 十六进制 FNV-1a 哈希。
 */
function legacyFnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

/**
 * 内容完整性校验：
 * - `sha256:<64 位十六进制>` 与原文摘录重算一致时通过，不一致阻断；
 * - 旧版 1–8 位十六进制只在能与摘录重算一致时按 legacy 通过，并标记 `legacy-hash` 待核；
 * - 其他格式与无法匹配的短十六进制不自动当作内建哈希，转待核由对应算法核验。
 * @param ctx - 证据读取上下文。
 * @returns 违规项、待核项或录入错误。
 */
function checkIntegrity(ctx: EntryContext): {
  violations: EvidenceCheckViolation[]
  pending: EvidenceCheckPending[]
} {
  const hash = firstText(ctx.record, ['contentHash', 'content_hash'])
  if (hash === undefined) return { violations: [], pending: [] }
  // 摘录用保留原文的读取器：contentHash 覆盖原始文本，trim 后重算会误报（S-PAT-011）。
  const snippet = firstTextRaw(ctx.record, ['snippet', 'excerpt', 'text'])
  const normalized = hash.trim()

  if (normalized.toLowerCase().startsWith(CONTENT_HASH_PREFIX)) {
    const hex = normalized.slice(CONTENT_HASH_PREFIX.length)
    if (!SHA256_HEX.test(hex)) {
      return {
        violations: [],
        pending: [pending(ctx, 'EVID-FORM-INTEGRITY', 'sha256: 哈希缺少 64 位十六进制摘要，无法核验完整性')],
      }
    }
    if (snippet === undefined) {
      return {
        violations: [],
        pending: [pending(ctx, 'EVID-FORM-INTEGRITY', '提供了内容哈希但缺少原文摘录，无法重算校验')],
      }
    }
    if (contentHash(snippet).toLowerCase() !== `${CONTENT_HASH_PREFIX}${hex.toLowerCase()}`) {
      return {
        violations: [
          violation(ctx, 'EVID-FORM-INTEGRITY', 'block', '原文摘录与 SHA-256 内容哈希不一致，证据完整性存疑'),
        ],
        pending: [],
      }
    }
    return { violations: [], pending: [] }
  }

  if (LEGACY_FNV_HEX.test(normalized)) {
    if (snippet === undefined) {
      return {
        violations: [],
        pending: [pending(ctx, 'EVID-FORM-INTEGRITY', '提供了旧版短哈希但缺少原文摘录，无法重算校验')],
      }
    }
    if (legacyFnv1a(snippet).toLowerCase() === normalized.toLowerCase()) {
      return {
        violations: [],
        pending: [
          pending(
            ctx,
            'EVID-FORM-INTEGRITY-LEGACY',
            `legacy-hash：旧版 FNV 哈希校验通过，但该格式为弱哈希；请改用 ${contentHash(snippet)}`,
          ),
        ],
      }
    }
    return {
      violations: [],
      pending: [
        pending(
          ctx,
          'EVID-FORM-INTEGRITY',
          '短十六进制无法确认为内建 FNV 哈希（与摘录不一致），不自动按内建哈希判定，需用对应算法独立核验',
        ),
      ],
    }
  }

  return {
    violations: [],
    pending: [
      pending(
        ctx,
        'EVID-FORM-INTEGRITY',
        '内容哈希不是 sha256:<64 位十六进制> 格式，需用对应算法独立核验，本原子未校验',
      ),
    ],
  }
}

/**
 * 核对举证期限。期限缺失时保留一条清单级待核项；提交日晚于期限且无理由时阻断。
 * @param ctx - 证据读取上下文。
 * @param deadline - 举证期限。
 * @returns 违规项、待核项或录入错误。
 */
export function checkDeadline(
  ctx: EntryContext,
  deadline: ResolvedDeadline,
): { violations: EvidenceCheckViolation[]; pending: EvidenceCheckPending[]; error?: string } {
  if ('missing' in deadline) return { violations: [], pending: [] }

  const submitted = readDate(ctx.record, SUBMITTED_FIELDS, false)
  if ('error' in submitted) return { violations: [], pending: [], error: submitted.error }
  if ('missing' in submitted) {
    return {
      violations: [],
      pending: [pending(ctx, 'EVID-TIME-SUBMITTED', `缺少提交日，无法核对是否在举证期限 ${deadline.text} 内提交`)],
    }
  }
  if (submitted.date.getTime() <= deadline.date.getTime()) return { violations: [], pending: [] }

  const justification = firstText(ctx.record, JUSTIFICATION_FIELDS)
  if (justification === undefined) {
    return {
      violations: [
        violation(
          ctx,
          'EVID-TIME-LATE',
          'block',
          `提交日 ${submitted.text} 晚于举证期限 ${deadline.text}，且未说明正当理由；逾期证据可能不被采纳`,
        ),
      ],
      pending: [],
    }
  }
  return {
    violations: [
      violation(
        ctx,
        'EVID-TIME-LATE-JUSTIFIED',
        'warn',
        `提交日 ${submitted.text} 晚于举证期限 ${deadline.text}，已说明理由：${justification}；是否采纳由合议组决定`,
      ),
    ],
    pending: [],
  }
}
