/**
 * The rehearsal exposes its failed steps as structure, so the closeout gate can
 * count rule-citation failures without matching report wording.
 *
 * This file runs the packaged checks once: a second `checkPackagedRuleCitations`
 * in the same process can observe a stale in-memory index, so the cross-check
 * with `checkAmendmentRehearsal` stays in its own worker.
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { amendmentRehearsalFailures, rehearsalProblems } from './rehearse-patent-amendment.ts'

const root = join(import.meta.dirname, '..')

describe('amendment rehearsal', () => {
  it('returns the failed amendment steps as a structure', () => {
    const failed = amendmentRehearsalFailures(root)
    expect(failed).toEqual([])
    expect(rehearsalProblems(failed)).toEqual([])
  }, 120_000)
})
