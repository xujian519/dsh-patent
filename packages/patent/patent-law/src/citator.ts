/**
 * Four-state validity citator: maps the six-state {@link CitationDecision} to
 * the coarser validity states (active / revised / repealed / unverified) a
 * legal-compliance layer needs.
 *
 * The mapping is fail-closed: every data gap — unverified transcription,
 * missing index, out-of-range article — reports `unverified` rather than
 * guessing at validity. A provision is `active` only when the shipped index
 * affirmatively shows it is in force; `revised` only when the index carries a
 * staleness or supersession record; `repealed` when an explicit repeal record
 * exists (currently none, reserved for M5-T1 snapshots).
 * @module @deepseek-ai/dsh-patent-law/citator
 */

import { articleCitationFocus, formatCitationNumber } from '@deepseek-ai/dsh-patent-core'
import { findArticle } from './baseline.ts'
import { lookUpGuidelineSection, resolveGuidelineView } from './guideline-view.ts'
import { parseLawReference } from './reference.ts'
import { queryArticleLineage } from './lineage.ts'
import type {
  LawBaseline,
  LawLineageSnapshot,
  LawName,
  LawReference,
  ValidityQuery,
  ValidityResult,
  ValidityState,
} from './types.ts'

/**
 * Decide the four-state validity of a provision against the loaded index.
 *
 * The function first resolves the provision text to a parsed reference, then
 * walks the index to determine whether the provision is active, revised,
 * repealed, or unverified. A null return from the parser means the provision
 * text is not a recognised citation form, which is reported as unverified.
 * @param query - the provision text and optional temporal/revision narrowing.
 * @param baselines - the loaded law index, keyed by law name.
 * @param lineage - optional lineage snapshot whose article status overrides the baseline for the statute it records.
 * @returns the validity result.
 */
export function queryValidity(
  query: ValidityQuery,
  baselines: Map<LawName, LawBaseline>,
  lineage?: LawLineageSnapshot,
): ValidityResult {
  const reference = parseLawReference(query.provision)
  if (reference === null) {
    return {
      reference: fallbackReference(query.provision),
      state: 'unverified',
      reason: `无法将「${query.provision}」解析为已索引的法条引用形式`,
    }
  }
  return decideValidity(reference, baselines, query, lineage)
}

/**
 * Decide the four-state validity of a parsed reference.
 *
 * This is the lower-level entry point when the caller has already parsed the
 * reference. The mapping rules are:
 *
 * | State       | Rule |
 * |-------------|------|
 * | `active`    | Entry found, transcribed, not a stale old path, and its paragraphs contain the cited one. |
 * | `revised`   | Statute lineage records a revision. |
 * | `repealed`  | Explicit repeal record (reserved; no current data path). |
 * | `unverified` | Missing/untranscribed entry, out of range, unknown law/revision, stale path, or successor with no transcribed changes. |
 *
 * A guideline section outside `versions` and `staleSections` was not modified by the successor
 * revision and keeps its 2023 text as current. A successor without transcribed change records
 * cannot tell which sections changed, so every section of that baseline is unverified.
 *
 * @param reference - the parsed law reference.
 * @param baselines - the loaded law index, keyed by law name.
 * @param query - optional temporal/revision narrowing.
 * @param lineage - optional lineage snapshot for statute article status override; it applies only when `lineage.law` is the referenced law.
 * @returns the validity result.
 */
export function decideValidity(
  reference: LawReference,
  baselines: Map<LawName, LawBaseline>,
  query: Pick<ValidityQuery, 'revision' | 'asOf'> = {},
  lineage?: LawLineageSnapshot,
): ValidityResult {
  const baseline = baselines.get(reference.law)
  if (baseline === undefined) {
    return {
      reference,
      state: 'unverified',
      reason: `本次部署没有随包索引《${reference.law}》，该法条有效性无法判定`,
    }
  }
  if (reference.kind === 'guideline-section') {
    return decideSectionValidity(reference, baseline, query)
  }
  return decideArticleValidity(reference, baseline, lineage)
}

/**
 * Decide the validity of a statute article.
 *
 * A statute article is `active` when it is indexed and its text is transcribed.
 * It is `unverified` when the entry is missing, not transcribed, or beyond the
 * article ceiling. The `revised` and `repealed` states do not currently arise
 * for statutes because the index does not carry repeal records for them; when
 * such records are added (M5-T1), this function will map them.
 * When a lineage snapshot of this statute is provided, the article's status is
 * overridden from the lineage record and the revision history is reported.
 */
function articleLabel(article: number, amendment?: number): string {
  return `第 ${article} 条${amendment === undefined ? '' : `之${formatCitationNumber(amendment)}`}`
}

function decideArticleValidity(
  reference: Extract<LawReference, { kind: 'law-article' }>,
  baseline: LawBaseline,
  lineage?: LawLineageSnapshot,
): ValidityResult {
  const entry = findArticle(baseline, reference.article, reference.amendment)
  const label = articleLabel(reference.article, reference.amendment)
  if (entry === undefined) {
    // A ceiling (verified or not) proves the article is out of range;
    // a verified ceiling gives a stronger reason.
    if (baseline.maxArticle !== null && reference.article > baseline.maxArticle) {
      if (baseline.maxVerifiedOn !== null) {
        return {
          reference,
          state: 'unverified',
          reason: `《${baseline.law}》共 ${baseline.maxArticle} 条，${label}不存在`,
        }
      }
      return {
        reference,
        state: 'unverified',
        reason: `${label}超出索引声明的上限 ${baseline.maxArticle} 条，但该上限本身尚未核验`,
      }
    }
    return {
      reference,
      state: 'unverified',
      reason: `《${baseline.law}》${label}不在索引中`,
    }
  }
  // A snapshot answers only for the statute it was recorded from: article
  // numbers repeat across laws, so another law's snapshot would lend this
  // article that statute's effective dates and status.
  // Checked before the transcription gate so that a lineage record can override
  // the unverified state from missing transcription (e.g. a repealed article
  // that was never transcribed).
  if (lineage !== undefined && lineage.law === reference.law && reference.amendment === undefined) {
    const articleLineage = queryArticleLineage(lineage, reference.article)
    // `unverified` 说的是沿革链里的历史版本不可考，不是现行条文不可核验：
    // 回落到 baseline 的转录判定，否则已转录并核验的条文（如第 71 条损害赔偿）
    // 会被报成「未判定」，与同一条引用的 law_verify 结论相反。
    if (articleLineage !== null && articleLineage.currentStatus !== 'unverified') {
      const revisionHistory = articleLineage.revisionHistory.map(r => ({
        revision: r.revision,
        effectiveDate: r.effectiveDate,
      }))
      // An active article still cannot vouch for a paragraph the index knows does
      // not exist; the other lineage states already answer for the article.
      const gap = articleLineage.currentStatus === 'active' ? narrowingGap(reference, entry, baseline.law) : null
      if (gap !== null) return { reference, state: 'unverified', reason: gap, entry, revisionHistory }
      return {
        reference,
        state: articleLineage.currentStatus,
        reason: buildLineageReason(baseline.law, reference.article, articleLineage.currentStatus),
        entry,
        revisionHistory,
      }
    }
  }
  if (entry.text === null || entry.sourceDoc === null || entry.verifiedOn === null) {
    return {
      reference,
      state: 'unverified',
      reason: `《${baseline.law}》${label}已索引，但条文尚未转录核验`,
      entry,
    }
  }
  const gap = narrowingGap(reference, entry, baseline.law)
  if (gap !== null) return { reference, state: 'unverified', reason: gap, entry }

  return {
    reference,
    state: 'active',
    reason: `《${baseline.law}》${label}现行有效（来源：${entry.sourceDoc}）`,
    entry,
  }
}

/**
 * The reason a cited paragraph or item cannot be accepted, or null when the
 * citation stays inside the entry.
 *
 * Both a missing item and an unverified paragraph or item fail closed: an
 * entry that cannot locate the cited provision does not make it active.
 * @param reference - the parsed article reference.
 * @param entry - the indexed article.
 * @param law - the law name, as the reason states it.
 * @returns the reason, or null.
 */
function narrowingGap(
  reference: { amendment?: number; paragraph?: number; item?: number },
  entry: { article: number; amendment?: number; paragraphs?: number[]; text: string | null },
  law: string,
): string | null {
  const gap = paragraphGap(reference, entry, law)
  if (gap !== null || entry.text === null) return gap
  if (reference.paragraph === undefined && reference.item === undefined) return null
  const focus = articleCitationFocus({
    article: entry.article,
    ...(entry.amendment === undefined ? {} : { amendment: entry.amendment }),
    ...(entry.paragraphs === undefined ? {} : { paragraphs: entry.paragraphs }),
    text: entry.text,
  }, reference)
  return focus.unverified ?? focus.missingItem
}

function paragraphGap(
  reference: { paragraph?: number },
  entry: { article: number; amendment?: number; paragraphs?: number[] },
  law: string,
): string | null {
  if (reference.paragraph === undefined || entry.paragraphs === undefined) return null
  if (entry.paragraphs.includes(reference.paragraph)) return null
  return `《${law}》${articleLabel(entry.article, entry.amendment)}索引载明共 ${String(entry.paragraphs.length)} 款，不含第 ${String(reference.paragraph)} 款`
}

/**
 * Decide the validity of a guideline section.
 *
 * A section is `active` when it is indexed, transcribed, and not a stale old
 * path. `staleSections` mark paths the current revision renumbered or deleted:
 * their 2023 text cannot be cited under the current numbering, so they are
 * `unverified`. `versions` replace the text of the sections the revision
 * changed; a section outside both lists was not modified and keeps its 2023
 * text as current. A baseline whose declared `supersededBy` revision is absent
 * from `versions` cannot tell which sections changed and is reported
 * `unverified`.
 */
function decideSectionValidity(
  reference: Extract<LawReference, { kind: 'guideline-section' }>,
  baseline: LawBaseline,
  query: Pick<ValidityQuery, 'revision'>,
): ValidityResult {
  // Resolve the version-aware view once and use it for all subsequent checks,
  // so the stale-section check sees the sections the verifier would see.
  const view = resolveGuidelineView(baseline, query.revision)
  if (view === null) {
    return {
      reference,
      state: 'unverified',
      reason: `索引中没有《专利审查指南》${query.revision} 的节正文，无法按该版本核验`,
    }
  }
  const { entry, stale, untranscribedReason } = lookUpGuidelineSection(baseline, view, reference.path)

  // A section covered by staleSections is an old path: the current revision
  // renumbered or deleted it, so its 2023 text cannot be verified against the
  // current numbering.
  if (stale !== undefined) {
    return {
      reference,
      state: 'unverified',
      stalePath: true,
      reason: `《专利审查指南》${reference.path} 是旧编号（${stale.reason}），不能按现行版本核验`,
      ...(entry !== undefined ? { entry } : {}),
      ...historyRecord(baseline),
    }
  }

  // A declared successor without transcribed changes leaves the scope of the
  // revision unknown; fail closed instead of treating every section as current.
  if (untranscribedReason !== null) {
    return {
      reference,
      state: 'unverified',
      reason: untranscribedReason,
      ...(entry !== undefined ? { entry } : {}),
      ...historyRecord(baseline),
    }
  }

  // When the entry is not found in the resolved view, the section is not
  // indexed (for this revision).
  if (entry === undefined) {
    return {
      reference,
      state: 'unverified',
      reason: `《专利审查指南》${reference.path} 不在索引中`,
    }
  }
  if (entry.text === null || entry.sourceDoc === null || entry.verifiedOn === null) {
    return {
      reference,
      state: 'unverified',
      reason: `《专利审查指南》${reference.path} 已索引，但正文尚未转录核验`,
      entry,
    }
  }
  return {
    reference,
    state: 'active',
    reason: `《专利审查指南》${reference.path} 现行有效（来源：${entry.sourceDoc}）`,
    entry,
    ...historyRecord(baseline),
  }
}

/** Build the revision history spread record; empty when no versions exist. */
function historyRecord(baseline: LawBaseline): { revisionHistory: Array<{ revision: string; effectiveDate: string }> } | {} {
  const history = buildRevisionHistory(baseline)
  return history !== undefined ? { revisionHistory: history } : {}
}

/** Build the revision history from a baseline's versions, when any exist. */
function buildRevisionHistory(baseline: LawBaseline): Array<{ revision: string; effectiveDate: string }> | undefined {
  if (baseline.versions.length === 0) return undefined
  return baseline.versions.map(version => ({
    revision: version.revision,
    effectiveDate: extractEffectiveDate(version.revision),
  }))
}

/**
 * Extract an effective date from a revision label, e.g.
 * `2026 年修订版（2026-01-01 施行）` → `2026-01-01`. Falls back to the revision
 * string itself when no date is embedded.
 */
function extractEffectiveDate(revision: string): string {
  const match = revision.match(/(\d{4}-\d{2}-\d{2})/u)
  return match !== null ? (match[1] as string) : revision
}

/**
 * Build a placeholder reference for a provision string the parser could not
 * resolve, so the result still carries a usable `raw` field.
 */
function fallbackReference(provision: string): LawReference {
  return {
    kind: 'guideline-section',
    law: '专利审查指南',
    path: provision,
    raw: provision,
  }
}

/**
 * A lineage status that decides the article. `unverified` is excluded: it says
 * the change history is incomplete, so the transcription verdict answers instead.
 */
type DecidedStatus = Exclude<ValidityState, 'unverified'>

/** How each decided lineage status reads in a reason. */
const LINEAGE_STATUS_LABELS: Record<DecidedStatus, string> = {
  active: '现行有效',
  revised: '已被修订',
  repealed: '已被废止',
}

/**
 * Build a human-readable reason string for a lineage-derived status.
 */
function buildLineageReason(law: string, article: number, status: DecidedStatus): string {
  return `《${law}》第 ${article} 条经沿革数据确认${LINEAGE_STATUS_LABELS[status]}`
}
