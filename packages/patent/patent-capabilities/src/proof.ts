/** Deployment mode and presentation rules for patent proof claims. */

/** Deployment verification mode selecting which proof levels may be claimed. */
export type TrustMode = 'minimal' | 'strong'

/** Closed proof level that a report or receipt may claim. */
export type ProofLevel = 'internal-recorded' | 'release-reviewed' | 'externally-verifiable'

/** Consumer scenario that renders proof metadata. */
export type ProofScenario = 'legal-authority' | 'delivery-approval' | 'page-count'

/** Proof metadata fields shared by reports and receipts. */
export interface ProofMetadata {
  /** Verification mode active when the evidence was produced. */
  readonly trustMode: TrustMode
  /** Strongest proof level the evidence claims. */
  readonly proofLevel: ProofLevel
}

/** Stable semantic identifiers rendered through caller-owned locale dictionaries. */
export const PROOF_PRESENTATION_KEYS = Object.freeze({
  trustMode: Object.freeze({
    minimal: 'patent.proof.trust-mode.minimal',
    strong: 'patent.proof.trust-mode.strong',
  }),
  proofLevel: Object.freeze({
    'internal-recorded': 'patent.proof.level.internal-recorded',
    'release-reviewed': 'patent.proof.level.release-reviewed',
    'externally-verifiable': 'patent.proof.level.externally-verifiable',
  }),
  scenario: Object.freeze({
    'legal-authority': 'patent.proof.scenario.legal-authority',
    'delivery-approval': 'patent.proof.scenario.delivery-approval',
    'page-count': 'patent.proof.scenario.page-count',
  }),
  limitation: Object.freeze({
    internalRecordOnly: 'patent.proof.limitation.internal-record-only',
    noTamperResistance: 'patent.proof.limitation.no-tamper-resistance',
    noOfflineVerification: 'patent.proof.limitation.no-offline-verification',
    scopeBoundToContent: 'patent.proof.limitation.scope-bound-to-content',
  }),
  rejection: Object.freeze({
    exceedsTrustMode: 'patent.proof.rejection.exceeds-trust-mode',
    exceedsScenario: 'patent.proof.rejection.exceeds-scenario',
    outsideAllowedScope: 'patent.proof.rejection.outside-allowed-scope',
  }),
} as const)

/** JSON schema of the proof-presentation record shared by tool results and legal-asset proofs. */
export const PROOF_PRESENTATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowed: { type: 'boolean', required: true },
    trustModeKey: { type: 'string', required: true },
    proofLevelKey: { type: 'string', required: true },
    scenarioKey: { type: 'string', required: true },
    limitationKeys: { type: 'array', required: true, items: { type: 'string' } },
    rejectionKey: { type: 'string' },
  },
} as const

const LEVELS_BY_TRUST_MODE: Readonly<Record<TrustMode, readonly ProofLevel[]>> = {
  minimal: ['internal-recorded', 'release-reviewed'],
  strong: ['internal-recorded', 'release-reviewed', 'externally-verifiable'],
}

const LEVELS_BY_SCENARIO: Readonly<Record<TrustMode, Readonly<Record<ProofScenario, readonly ProofLevel[]>>>> = {
  minimal: {
    'legal-authority': ['internal-recorded', 'release-reviewed'],
    'delivery-approval': ['internal-recorded'],
    'page-count': ['internal-recorded', 'release-reviewed'],
  },
  strong: {
    'legal-authority': ['internal-recorded', 'release-reviewed', 'externally-verifiable'],
    'delivery-approval': ['internal-recorded', 'release-reviewed', 'externally-verifiable'],
    'page-count': ['internal-recorded', 'release-reviewed', 'externally-verifiable'],
  },
}

const LIMITATION_KEYS_BY_LEVEL: Readonly<Record<ProofLevel, readonly string[]>> = Object.freeze({
  'internal-recorded': Object.freeze([
    PROOF_PRESENTATION_KEYS.limitation.internalRecordOnly,
    PROOF_PRESENTATION_KEYS.limitation.noTamperResistance,
    PROOF_PRESENTATION_KEYS.limitation.noOfflineVerification,
    PROOF_PRESENTATION_KEYS.limitation.scopeBoundToContent,
  ]),
  'release-reviewed': Object.freeze([
    PROOF_PRESENTATION_KEYS.limitation.noTamperResistance,
    PROOF_PRESENTATION_KEYS.limitation.noOfflineVerification,
    PROOF_PRESENTATION_KEYS.limitation.scopeBoundToContent,
  ]),
  'externally-verifiable': Object.freeze([
    PROOF_PRESENTATION_KEYS.limitation.scopeBoundToContent,
  ]),
})

/** Input for projecting one proof claim into stable semantic keys. */
export interface ProofPresentationInput {
  /** Verification mode active for the render. */
  readonly trustMode: TrustMode
  /** Proof level claimed by the report or receipt. */
  readonly proofLevel: ProofLevel
  /** Consumer scenario rendering the claim. */
  readonly scenario: ProofScenario
  /** Levels supported by the caller's evidence; narrows the trust-mode and scenario limits. */
  readonly allowedLevels?: readonly ProofLevel[]
}

/** Stable presentation keys for a proof claim allowed by its trust mode and evidence scope. */
export interface AllowedProofPresentation {
  /** Whether the claimed proof level may be rendered. */
  readonly allowed: true
  /** Stable key naming the trust mode. */
  readonly trustModeKey: string
  /** Stable key naming the claimed proof level. */
  readonly proofLevelKey: string
  /** Stable key naming the rendering scenario. */
  readonly scenarioKey: string
  /** Stable caveat keys that must be rendered beside the claim. */
  readonly limitationKeys: readonly string[]
}

/** Stable presentation keys for a proof claim rejected by its trust mode or evidence scope. */
export interface RejectedProofPresentation {
  /** Whether the claimed proof level may be rendered; always false for rejected claims. */
  readonly allowed: false
  /** Stable key naming the trust mode. */
  readonly trustModeKey: string
  /** Stable key naming the claimed proof level. */
  readonly proofLevelKey: string
  /** Stable key naming the rendering scenario. */
  readonly scenarioKey: string
  /** Stable caveat keys describing the claimed level. */
  readonly limitationKeys: readonly string[]
  /** Stable key naming why the claim cannot be rendered. */
  readonly rejectionKey: string
}

/** Deterministic presentation projection for one proof claim. */
export type ProofPresentation = AllowedProofPresentation | RejectedProofPresentation

/**
 * Project one proof claim into stable semantic keys without IO or localized copy.
 * A caller-supplied `allowedLevels` list can narrow what the evidence supports but
 * cannot widen what the trust mode and scenario permit.
 * @param input - Trust mode, claimed proof level, scenario, and optionally supported levels.
 * @returns Allowance decision, stable semantic keys, and mandatory limitation keys.
 */
export function projectProofPresentation(input: ProofPresentationInput): ProofPresentation {
  const trustModeKey = PROOF_PRESENTATION_KEYS.trustMode[input.trustMode]
  const proofLevelKey = PROOF_PRESENTATION_KEYS.proofLevel[input.proofLevel]
  const scenarioKey = PROOF_PRESENTATION_KEYS.scenario[input.scenario]
  const limitationKeys = LIMITATION_KEYS_BY_LEVEL[input.proofLevel]
  const base = { trustModeKey, proofLevelKey, scenarioKey, limitationKeys }
  if (!LEVELS_BY_TRUST_MODE[input.trustMode].includes(input.proofLevel)) {
    return { ...base, allowed: false, rejectionKey: PROOF_PRESENTATION_KEYS.rejection.exceedsTrustMode }
  }
  if (!LEVELS_BY_SCENARIO[input.trustMode][input.scenario].includes(input.proofLevel)) {
    return { ...base, allowed: false, rejectionKey: PROOF_PRESENTATION_KEYS.rejection.exceedsScenario }
  }
  if (input.allowedLevels !== undefined && !input.allowedLevels.includes(input.proofLevel)) {
    return { ...base, allowed: false, rejectionKey: PROOF_PRESENTATION_KEYS.rejection.outsideAllowedScope }
  }
  return { ...base, allowed: true }
}
