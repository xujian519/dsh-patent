import { describe, expect, it } from 'vitest'
import {
  PROOF_PRESENTATION_KEYS,
  projectProofPresentation,
} from '../src/index.ts'
import type { ProofLevel, ProofScenario, TrustMode } from '../src/index.ts'

const TRUST_MODES: readonly TrustMode[] = ['minimal', 'strong']
const PROOF_LEVELS: readonly ProofLevel[] = [
  'internal-recorded',
  'release-reviewed',
  'externally-verifiable',
]
const SCENARIOS: readonly ProofScenario[] = ['legal-authority', 'delivery-approval', 'page-count']

describe('proof presentation projection', () => {
  it('rejects externally-verifiable claims under the minimal trust mode for every consumer scenario', () => {
    for (const scenario of SCENARIOS) {
      const projected = projectProofPresentation({
        trustMode: 'minimal',
        proofLevel: 'externally-verifiable',
        scenario,
      })
      expect(projected.allowed).toBe(false)
      if (projected.allowed) throw new Error('unreachable')
      expect(projected.rejectionKey).toBe(PROOF_PRESENTATION_KEYS.rejection.exceedsTrustMode)
    }
  })

  it('restricts minimal delivery approvals to internal records while legal sources and page counts may be release-reviewed', () => {
    const approvalRelease = projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'release-reviewed',
      scenario: 'delivery-approval',
    })
    expect(approvalRelease.allowed).toBe(false)
    if (approvalRelease.allowed) throw new Error('unreachable')
    expect(approvalRelease.rejectionKey).toBe(PROOF_PRESENTATION_KEYS.rejection.exceedsScenario)

    for (const scenario of ['legal-authority', 'page-count'] as const) {
      expect(projectProofPresentation({
        trustMode: 'minimal',
        proofLevel: 'release-reviewed',
        scenario,
      }).allowed).toBe(true)
    }
    for (const scenario of SCENARIOS) {
      expect(projectProofPresentation({
        trustMode: 'minimal',
        proofLevel: 'internal-recorded',
        scenario,
      }).allowed).toBe(true)
    }
  })

  it('permits every proof level when the strong trust mode is active', () => {
    for (const scenario of SCENARIOS) {
      for (const proofLevel of PROOF_LEVELS) {
        expect(projectProofPresentation({ trustMode: 'strong', proofLevel, scenario }).allowed).toBe(true)
      }
    }
  })

  it('lets allowedLevels narrow evidence scope but never widen the trust-mode limit', () => {
    const narrowed = projectProofPresentation({
      trustMode: 'strong',
      proofLevel: 'externally-verifiable',
      scenario: 'legal-authority',
      allowedLevels: ['internal-recorded', 'release-reviewed'],
    })
    expect(narrowed.allowed).toBe(false)
    if (narrowed.allowed) throw new Error('unreachable')
    expect(narrowed.rejectionKey).toBe(PROOF_PRESENTATION_KEYS.rejection.outsideAllowedScope)

    const widened = projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'externally-verifiable',
      scenario: 'legal-authority',
      allowedLevels: ['externally-verifiable'],
    })
    expect(widened.allowed).toBe(false)
    if (widened.allowed) throw new Error('unreachable')
    expect(widened.rejectionKey).toBe(PROOF_PRESENTATION_KEYS.rejection.exceedsTrustMode)

    const empty = projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'internal-recorded',
      scenario: 'delivery-approval',
      allowedLevels: [],
    })
    expect(empty.allowed).toBe(false)
    if (empty.allowed) throw new Error('unreachable')
    expect(empty.rejectionKey).toBe(PROOF_PRESENTATION_KEYS.rejection.outsideAllowedScope)

    const permitted = projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'internal-recorded',
      scenario: 'delivery-approval',
      allowedLevels: ['internal-recorded'],
    })
    expect(permitted.allowed).toBe(true)
  })

  it('returns stable semantic keys without localized copy', () => {
    expect(projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'internal-recorded',
      scenario: 'delivery-approval',
    })).toEqual({
      allowed: true,
      trustModeKey: 'patent.proof.trust-mode.minimal',
      proofLevelKey: 'patent.proof.level.internal-recorded',
      scenarioKey: 'patent.proof.scenario.delivery-approval',
      limitationKeys: [
        'patent.proof.limitation.internal-record-only',
        'patent.proof.limitation.no-tamper-resistance',
        'patent.proof.limitation.no-offline-verification',
        'patent.proof.limitation.scope-bound-to-content',
      ],
    })

    expect(projectProofPresentation({
      trustMode: 'strong',
      proofLevel: 'externally-verifiable',
      scenario: 'page-count',
    })).toEqual({
      allowed: true,
      trustModeKey: 'patent.proof.trust-mode.strong',
      proofLevelKey: 'patent.proof.level.externally-verifiable',
      scenarioKey: 'patent.proof.scenario.page-count',
      limitationKeys: ['patent.proof.limitation.scope-bound-to-content'],
    })

    const rejected = projectProofPresentation({
      trustMode: 'minimal',
      proofLevel: 'externally-verifiable',
      scenario: 'legal-authority',
    })
    expect(rejected).toEqual({
      allowed: false,
      trustModeKey: 'patent.proof.trust-mode.minimal',
      proofLevelKey: 'patent.proof.level.externally-verifiable',
      scenarioKey: 'patent.proof.scenario.legal-authority',
      limitationKeys: ['patent.proof.limitation.scope-bound-to-content'],
      rejectionKey: 'patent.proof.rejection.exceeds-trust-mode',
    })
  })

  it('always includes required limitation keys and keeps every emitted key a stable semantic identifier', () => {
    for (const trustMode of TRUST_MODES) {
      for (const scenario of SCENARIOS) {
        for (const proofLevel of PROOF_LEVELS) {
          const projected = projectProofPresentation({ trustMode, proofLevel, scenario })
          const keys = [projected.trustModeKey, projected.proofLevelKey, projected.scenarioKey, ...projected.limitationKeys]
          if (!projected.allowed) keys.push(projected.rejectionKey)
          for (const key of keys) expect(key).toMatch(/^patent\.proof\.[a-z0-9-]+(?:\.[a-z0-9-]+)*$/u)
          expect(projected.limitationKeys.length).toBeGreaterThan(0)
          expect(projected.limitationKeys).toContain(PROOF_PRESENTATION_KEYS.limitation.scopeBoundToContent)
          if (proofLevel === 'internal-recorded') {
            expect(projected.limitationKeys).toContain(PROOF_PRESENTATION_KEYS.limitation.internalRecordOnly)
          }
          if (proofLevel !== 'externally-verifiable') {
            expect(projected.limitationKeys).toContain(PROOF_PRESENTATION_KEYS.limitation.noTamperResistance)
            expect(projected.limitationKeys).toContain(PROOF_PRESENTATION_KEYS.limitation.noOfflineVerification)
          }
        }
      }
    }
  })
})
