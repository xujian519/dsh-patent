/**
 * Resolve a guideline baseline to the revision being decided, and find the
 * stale-text records a cited path covers.
 *
 * Both the citation verifier and the validity citator ask these two questions,
 * so the merge and coverage rules live here. The verifier adds its own cache on
 * top; the rules themselves stay in one place.
 * @module @deepseek-ai/dsh-patent-law/guideline-view
 */

import { findSection } from './baseline.ts'
import { coversSection } from './section-path.ts'
import type { LawBaseline, SectionEntry, StaleSection } from './types.ts'

/**
 * Whether the guideline baseline's declared successor revision has transcribed
 * section changes in the index.
 *
 * When `supersededBy` names a revision absent from `versions`, the index cannot
 * tell which sections the revision changed, so the verifier and the citator
 * fail closed instead of treating untouched sections as current.
 * @param baseline - the loaded guideline baseline.
 * @returns true when no successor is declared or its revision is transcribed.
 */
export function isSuccessorTranscribed(baseline: LawBaseline): boolean {
  const successor = baseline.supersededBy
  return successor === null || baseline.versions.some(version => version.revision === successor)
}

/**
 * Why a resolved guideline view whose declared successor has no transcribed
 * changes cannot decide a section, when that condition holds.
 *
 * The verifier and the citator report the same `unverified` reason for an
 * untouched section instead of treating it as current.
 * @param baseline - the loaded guideline baseline.
 * @param view - the resolved guideline view.
 * @returns the shared unverified reason, or null when no successor is declared or it is transcribed.
 */
export function untranscribedSuccessorReason(baseline: LawBaseline, view: LawBaseline): string | null {
  if (view.supersededBy === null || isSuccessorTranscribed(baseline)) return null
  return `《专利审查指南》已声明被${view.supersededBy}取代，但索引没有该版本的节修订记录，无法判断哪些节未修改`
}

/**
 * One guideline section's index entry and revision gaps within a resolved view.
 */
export interface GuidelineSectionState {
  /** The section entry in the resolved view, when indexed. */
  entry: SectionEntry | undefined
  /** The stale-text record covering or inherited by the path, when one exists. */
  stale: StaleSection | undefined
  /** The shared unverified reason when the declared successor has no transcribed changes. */
  untranscribedReason: string | null
}

/**
 * Look up the index entry, stale-text record, and successor gap shared by the
 * verifier and the citator for one guideline-section path.
 * @param baseline - the loaded guideline baseline.
 * @param view - the resolved guideline view.
 * @param path - the cited normalized section path.
 * @returns the entry, stale record, and untranscribed-successor reason.
 */
export function lookUpGuidelineSection(baseline: LawBaseline, view: LawBaseline, path: string): GuidelineSectionState {
  return {
    entry: findSection(view, path),
    stale: staleSectionFor(view, path),
    untranscribedReason: untranscribedSuccessorReason(baseline, view),
  }
}

/**
 * Resolve the guideline baseline view for a revision.
 *
 * Without a revision, the latest transcribed override is applied
 * automatically. When the current revision is transcribed, every version up to
 * it is merged oldest first; when it is not, the superseded revision is
 * targeted instead. A revision the caller names but the index does not carry
 * selects nothing, so the citation is reported as unverified rather than
 * decided against the base text.
 * @param baseline - the loaded guideline baseline.
 * @param revision - the requested revision, or undefined for the latest.
 * @returns the merged view, the base baseline, or null when the named revision is unknown.
 */
export function resolveGuidelineView(baseline: LawBaseline, revision: string | undefined): LawBaseline | null {
  const current = baseline.supersededBy
  const transcribed = isSuccessorTranscribed(baseline)
  const target = revision ?? (transcribed ? baseline.versions.at(-1)?.revision : current) ?? null
  if (target === null || target === baseline.revision) return baseline
  const targetIndex = baseline.versions.findIndex(version => version.revision === target)
  if (targetIndex < 0) return revision === undefined ? baseline : null
  const applied = baseline.versions.slice(0, targetIndex + 1)
  const overridden = new Map<string, SectionEntry>()
  const added = new Map<string, SectionEntry>()
  const basePaths = new Set(baseline.sections.map(section => section.path))
  for (const version of applied) {
    for (const section of version.sections) {
      overridden.set(section.path, section)
      if (!basePaths.has(section.path)) added.set(section.path, section)
    }
  }
  return {
    ...baseline,
    sections: [
      ...baseline.sections.map(section => overridden.get(section.path) ?? section),
      ...added.values(),
    ].sort((a, b) => a.path.localeCompare(b.path)),
    // Intentionally cleared: the resolved view targets a single revision, so
    // downstream consumers should not recurse into version history.
    staleSections: baseline.staleSections.filter(stale => !overridden.has(stale.path)),
    versions: [],
  }
}

/**
 * Find the stale-text record a citation covers.
 *
 * A citation to a parent section covers the stale subsection, and a citation to
 * a subsection inherits a stale ancestor, so both directions count.
 * @param baseline - the guideline baseline.
 * @param path - the cited normalized section path.
 * @returns the stale record covering or inherited by the path, when one exists.
 */
export function staleSectionFor(baseline: LawBaseline, path: string): StaleSection | undefined {
  return baseline.staleSections.find(stale =>
    coversSection(path, stale.path) || coversSection(stale.path, path))
}
