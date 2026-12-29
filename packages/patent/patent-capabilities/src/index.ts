/**
 * Neutral capability contracts shared by patent-filing and patent-tools.
 * @module @deepseek-ai/dsh-patent-capabilities
 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import {
  isJsonRecord,
  readNonEmptyString,
  type FigureCapabilityProviders,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'

export type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'

/** Cordis service key for the managed patent-filing host bridge. */
export const PATENT_FILING_MANAGED_SERVICE = 'patentFilingManaged' as const

/** Cordis service key for figure verification and delivery providers. */
export const PATENT_FIGURE_CAPABILITIES_SERVICE = 'patentFigureCapabilities' as const

/** Filing delivery profile selected by a call. */
export type DeliveryProfile = 'review' | 'formal'

type ManagedFilingDigest = Branded<'PatentCaseDigest'>
type ManagedFilingMatterId = Branded<'PatentCaseMatterId'>
type ManagedFilingResourceId = Branded<'PatentCaseResourceId'>
type ManagedFilingRevisionId = Branded<'PatentCaseRevisionId'>
type ManagedFilingCandidateId = Branded<'PatentCaseCandidateId'>

/** Parsed managed-operation admission record for a filing review or build request. */
export interface ParsedFilingReviewRequest {
  /** The parser selected a managed case operation. */
  readonly kind: 'managed-operation'
  /** Governed action recorded on the operation. */
  readonly action: 'filing.review'
  /** Optional case identity supplied by the call for binding checks. */
  readonly caseId?: string
  /** Domain type of the current filing draft resource selected as the base. */
  readonly targetDomainType: string
  /** Exact committed draft revision selected by the call, when both identifiers are present. */
  readonly baseRevisions?: readonly {
    /** Draft resource whose revision is the base. */
    readonly resourceId: ManagedFilingResourceId
    /** Exact committed draft revision selected by the call. */
    readonly revisionId: ManagedFilingRevisionId
  }[]
}

/** Filing draft identifiers read from tool arguments before operation-specific validation. */
export interface FilingDraftArguments {
  /** Optional case identity supplied by the call for binding checks. */
  readonly caseId: string | undefined
  /** Non-empty draft resource identifier supplied by the call. */
  readonly resourceId: string | undefined
  /** Non-empty draft revision identifier supplied by the call. */
  readonly revisionId: string | undefined
  /** Whether the call supplied `draft_resource_id`, including an empty or non-string value. */
  readonly hasResourceId: boolean
  /** Whether the call supplied `draft_revision_id`, including an empty or non-string value. */
  readonly hasRevisionId: boolean
}

/**
 * Read the filing draft identifiers shared by review and draft-save admission.
 * @param args - Parsed model arguments for the tool call.
 * @returns Draft identifiers and supplied-field flags, or undefined for a non-object argument value.
 */
export function readFilingDraftArguments(args: unknown): FilingDraftArguments | undefined {
  if (!isJsonRecord(args)) return undefined
  return {
    caseId: readNonEmptyString(args, 'caseId'),
    resourceId: readNonEmptyString(args, 'draft_resource_id'),
    revisionId: readNonEmptyString(args, 'draft_revision_id'),
    hasResourceId: args.draft_resource_id !== undefined,
    hasRevisionId: args.draft_revision_id !== undefined,
  }
}

/**
 * Parse the filing-review operation fields shared by filing and workflow tools.
 * @param args - Parsed model arguments for the tool call.
 * @param targetDomainType - Filing draft resource domain type.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseFilingReviewRequest(
  args: unknown,
  targetDomainType: string,
): ParsedFilingReviewRequest | undefined {
  const draft = readFilingDraftArguments(args)
  if (draft === undefined) return undefined
  const { caseId, resourceId, revisionId } = draft
  const baseRevisions = resourceId === undefined || revisionId === undefined
    ? undefined
    : [{
      resourceId: brandString<ManagedFilingResourceId>(resourceId),
      revisionId: brandString<ManagedFilingRevisionId>(revisionId),
    }]
  return {
    kind: 'managed-operation',
    action: 'filing.review',
    ...(caseId === undefined ? {} : { caseId }),
    targetDomainType,
    ...(baseRevisions === undefined ? {} : { baseRevisions }),
  }
}

/** Structural validation requirement accepted by the managed filing scope port. */
export interface CandidateValidationRequirement {
  /** Capability recorded by the professional validation. */
  readonly capability: string
  /** Implementation version bound by the validation. */
  readonly implementationVersion: string
  /** Rule version bound by the validation. */
  readonly ruleVersion: string
}

/** Immutable professional validation recorded through the managed filing scope port. */
export interface ManagedFilingValidationRecord {
  /** Case record identity of the stored validation. */
  readonly recordId: ManagedFilingDigest
  /** Stable validation identity. */
  readonly validationId: string
  /** Case restriction generation observed when the validation was written. */
  readonly restrictionGeneration: number
}

/** Validation input written through the managed filing scope port. */
export interface ManagedFilingValidationWrite {
  /** Optional stable validation identity; the host derives one when omitted. */
  readonly validationId?: string
  /** Capability performed by the validation. */
  readonly capability: string
  /** Implementation version bound by the validation. */
  readonly implementationVersion: string
  /** Rule version bound by the validation. */
  readonly ruleVersion: string
  /** Input references consumed by the validation. */
  readonly inputRefs: readonly string[]
  /** Content digests produced or checked by the validation. */
  readonly outputDigests: readonly ManagedFilingDigest[]
  /** Validation outcome. */
  readonly outcome: 'passed' | 'failed' | 'not_assessed'
  /** Conditions attached to the outcome. */
  readonly conditions: readonly string[]
  /** Optional revision-level integration evidence. */
  readonly integration?: {
    /** Whether the validation independently covers its output or joins declared inputs. */
    readonly mode: 'independent' | 'joint'
    /** Exact committed revisions covered by the validation. */
    readonly revisionRefs: readonly {
      /** Resource covered by the validation. */
      readonly resourceId: ManagedFilingResourceId
      /** Revision covered by the validation. */
      readonly revisionId: ManagedFilingRevisionId
      /** Committed snapshot digest of that revision. */
      readonly snapshotDigest: ManagedFilingDigest
    }[]
  }
}

/** Immutable candidate returned by the managed filing scope port. */
export interface ManagedFilingCandidateRegistration {
  /** Whether the candidate was newly recorded or replayed. */
  readonly status: 'recorded' | 'replayed'
  /** Stable candidate identity. */
  readonly candidateId: ManagedFilingCandidateId
  /** Case record identity of the candidate. */
  readonly candidateRecordId: ManagedFilingDigest
  /** Artifact references covered by the candidate. */
  readonly artifactRefs: readonly string[]
}

/** Managed scope port consumed by filing without importing a case-store implementation. */
export interface ManagedFilingScope {
  /** Matter that owns the operation. */
  readonly matterId: ManagedFilingMatterId
  /** Governed action recorded on the operation. */
  readonly action: string
  /** Exact base revisions declared by the operation. */
  readonly baseRevisions: readonly {
    /** Resource whose revision is a base. */
    readonly resourceId: ManagedFilingResourceId
    /** Committed base revision, or null for a new resource. */
    readonly revisionId: ManagedFilingRevisionId | null
  }[]
  /** Scoped artifact access. */
  readonly artifacts: {
    /**
     * Read one exact managed artifact by reference.
     * @param ref - exact managed artifact reference.
     * @returns the artifact text.
     */
    getArtifact(ref: string): Promise<{ readonly text: string }>
  }
  /**
   * Read one immutable object by digest.
   * @param digest - content digest of the stored object.
   * @returns the stored bytes.
   */
  readObject(digest: ManagedFilingDigest): Promise<{ readonly bytes: Uint8Array }>
  /**
   * Read one declared committed revision and its snapshot digest.
   * @param resourceId - resource whose revision is read.
   * @param revisionId - committed revision to read.
   * @returns the revision bytes and committed snapshot digest.
   */
  readRevision(
    resourceId: ManagedFilingResourceId,
    revisionId: ManagedFilingRevisionId,
  ): Promise<{ readonly bytes: Uint8Array; readonly snapshotDigest: ManagedFilingDigest }>
  /**
   * Store immutable content and return its digest and byte length.
   * @param content - text or bytes to store.
   * @returns the stored content digest and byte length.
   */
  putObject(content: string | Uint8Array): Promise<{
    readonly digest: ManagedFilingDigest
    readonly byteLength: number
  }>
  /**
   * Record one professional validation bound to the operation.
   * @param write - validation content to record.
   * @returns the immutable stored validation record.
   */
  putValidation(write: ManagedFilingValidationWrite): Promise<ManagedFilingValidationRecord>
  /**
   * Register the candidate covering the operation's artifacts and validations.
   * @param options - artifact digests, input references, and required validations to bind.
   * @returns the recorded or replayed candidate registration.
   */
  registerCandidate(options?: {
    readonly artifactDigests?: readonly ManagedFilingDigest[]
    readonly inputRefs?: readonly string[]
    readonly requiredValidations?: readonly CandidateValidationRequirement[]
  }): Promise<ManagedFilingCandidateRegistration>
}

/** Exact draft revision selected for a managed filing tool call. */
export interface ManagedFilingDraftRevision {
  /** Draft resource identifier supplied by the tool call. */
  readonly resourceId: string
  /** Committed revision identifier supplied by the tool call. */
  readonly revisionId: string
}

/** Trusted inputs for resolving one managed filing operation scope. */
export interface ManagedFilingScopeRequest {
  /** Case identifier named by the call, when present. */
  readonly caseId?: string
  /** Explicit committed draft revision; omitted selects the unique current draft head. */
  readonly draftRevision?: ManagedFilingDraftRevision
  /** Explicit target project for a matter that contains more than one project. */
  readonly projectId?: string
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Trusted inputs for saving one managed filing draft as a committed resource revision. */
export interface ManagedFilingDraftSaveRequest {
  /** Case identifier named by the call, when present. */
  readonly caseId?: string
  /** Existing draft resource for an update; omitted with the revision creates a new resource. */
  readonly draftResourceId?: string
  /** Exact committed base revision selected for an update. */
  readonly draftRevisionId?: string
  /** Untrusted draft value validated by the host before any write. */
  readonly draft: unknown
  /** Exact parsed tool arguments bound to operation replay identity. */
  readonly request: unknown
}

/** Committed or replayed managed filing draft revision returned to the tool. */
export interface ManagedFilingDraftSaveResult {
  /** Whether the call published a commit or replayed an existing result. */
  readonly status: 'committed' | 'replayed'
  /** Registered immutable candidate identifier. */
  readonly candidateId: string
  /** Candidate record digest referenced by the commit. */
  readonly candidateRecordId: string
  /** Published commit record digest. */
  readonly commitId: string
  /** Draft resource owning the committed revision. */
  readonly resourceId: string
  /** New or replayed committed revision identifier. */
  readonly revisionId: string
  /** Digest of the committed canonical draft snapshot bytes. */
  readonly snapshotDigest: string
  /** Exact byte length of the committed draft snapshot. */
  readonly byteLength: number
}

/** Host checks run before composing one managed filing draft. */
export interface ManagedFilingInputCheckResult {
  /** Non-blocking review warnings to carry on the composed result. */
  readonly warnings?: readonly string[]
  /** Extra input references bound into the written validation record. */
  readonly inputRefs?: readonly string[]
}

/** Scope and figure providers bound to one managed filing call. */
export interface ManagedFilingScopeResolution {
  /** Guarded per-call case operation scope. */
  readonly scope: ManagedFilingScope
  /** Figure providers reading only through the same scope. */
  readonly figureCapabilities: FigureCapabilityProviders
  /** Assert current input-bound validations before the engine composes the draft. */
  readonly inputChecks: (input: {
    readonly draft: SpecDraft
    readonly profile: DeliveryProfile
  }) => Promise<ManagedFilingInputCheckResult | void>
}

/** Host bridge resolving managed filing scopes and scoped figure providers. */
export interface PatentFilingManagedHost {
  /**
   * Resolve the bound Session's managed operation for one filing call.
   * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
   * @param request - Case id, optional exact draft revision, and parsed arguments.
   * @returns The guarded scope and figure providers, or `undefined` for a legacy call.
   */
  resolveManagedFilingScope(
    exec: ToolRunContext,
    request: ManagedFilingScopeRequest,
  ): Promise<ManagedFilingScopeResolution | undefined>
  /**
   * Save one controlled filing draft as a committed managed resource revision.
   * @param exec - Tool execution carrying the trusted Agent, call identity, and signal.
   * @param request - Case id, optional exact base revision, draft, and parsed arguments.
   * @returns The committed or replayed revision summary, or `undefined` for a legacy call.
   */
  saveManagedFilingDraft(
    exec: ToolRunContext,
    request: ManagedFilingDraftSaveRequest,
  ): Promise<ManagedFilingDraftSaveResult | undefined>
}

export {
  PROOF_PRESENTATION_KEYS,
  PROOF_PRESENTATION_SCHEMA,
  projectProofPresentation,
  type AllowedProofPresentation,
  type ProofLevel,
  type ProofMetadata,
  type ProofPresentation,
  type ProofPresentationInput,
  type ProofScenario,
  type RejectedProofPresentation,
  type TrustMode,
} from './proof.ts'
export * from './legal-asset-records.ts'
export * from './legal-asset-maintenance.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed filing host bridge provided outside the filing package. */
    patentFilingManaged?: PatentFilingManagedHost
    /** Figure verification and delivery providers bound to the current service realm. */
    patentFigureCapabilities?: FigureCapabilityProviders
  }
}
