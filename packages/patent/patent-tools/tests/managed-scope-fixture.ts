import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseToolScope, CaseValidationWrite, RegisterCandidateOptions } from '@deepseek-ai/dsh-patent-case-tools'
import {
  sha256Hex,
  type CaseId,
  type DrawingArtifact,
  type FigureId,
  type PdirSemantic,
  type SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  ArtifactError,
  artifactRef,
  parseArtifactRef,
  type ArtifactMeta,
  type ArtifactWrite,
  type LoadedArtifact,
  type ScopedArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildDrawingArtifactV2, serializeDrawingArtifactV2 } from '../src/figure/artifact.ts'

const encoder = new TextEncoder()

/** In-memory managed artifact and object port used by tool-level tests. */
export interface MemoryFigurePort {
  readonly artifacts: ScopedArtifactStore
  readonly objectBytes: Map<string, Uint8Array>
  readonly candidateCalls: RegisterCandidateOptions[]
  readonly validationCalls: CaseValidationWrite[]
  readonly revisionCalls: { readonly resourceId: CaseToolScope['context']['baseRevisions'][number]['resourceId']; readonly revisionId: NonNullable<CaseToolScope['context']['baseRevisions'][number]['revisionId']> }[]
  scopeFor(overrides?: {
    readonly matterId?: string
    readonly action?: string
    readonly restrictionGeneration?: number
  }): CaseToolScope
}

function contentDigest(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function memoryArtifacts(): ScopedArtifactStore & { readonly texts: Map<string, string> } {
  const texts = new Map<string, string>()
  const metas = new Map<string, ArtifactMeta>()
  const store = {
    texts,
    async putArtifact(write: ArtifactWrite): Promise<ArtifactMeta> {
      if (write.text.trim().length === 0) throw new ArtifactError('empty-artifact', 'empty')
      const ref = artifactRef(write.name, write.text)
      const existing = metas.get(ref)
      if (existing !== undefined) return existing
      const digest = ref.slice(ref.indexOf('@') + 1)
      const meta: ArtifactMeta = {
        name: write.name,
        ref,
        digest,
        bytes: encoder.encode(write.text).byteLength,
        stageId: write.stageId,
        manifestId: write.manifestId,
        runId: write.runId,
        createdAt: write.createdAt ?? '2026-12-20T00:00:00.000Z',
      }
      texts.set(ref, write.text)
      metas.set(ref, meta)
      return meta
    },
    async putContentAddressed(name: ArtifactMeta['name'], text: string) {
      if (text.trim().length === 0) throw new ArtifactError('empty-artifact', 'empty')
      const ref = artifactRef(name, text)
      texts.set(ref, text)
      return { ref, digest: ref.slice(ref.indexOf('@') + 1) }
    },
    async getArtifact(ref: string): Promise<LoadedArtifact> {
      const parsed = parseArtifactRef(ref)
      const text = texts.get(ref)
      if (text === undefined) throw new ArtifactError('missing-artifact', `missing ${ref}`)
      if (artifactRef(parsed.name, text) !== ref) throw new ArtifactError('digest-mismatch', `changed ${ref}`)
      const meta = metas.get(ref)
      return { text, ...(meta === undefined ? {} : { meta }) }
    },
    async listArtifacts(): Promise<ArtifactMeta[]> {
      return [...metas.values()]
    },
  } satisfies ScopedArtifactStore & { readonly texts: Map<string, string> }
  return store
}

/**
 * Build one shared in-memory backend; each `scopeFor` call returns a fresh call-scoped handle.
 * @param defaultMatter - Stable MatterId used when an override is omitted.
 * @returns Memory artifact port and scope factory.
 */
export function createMemoryFigurePort(
  defaultMatter = 'matter_11111111111111111111111111111111',
): MemoryFigurePort {
  const store = memoryArtifacts()
  const objectBytes = new Map<string, Uint8Array>()
  const candidateCalls: RegisterCandidateOptions[] = []
  const validationCalls: CaseValidationWrite[] = []
  const revisionCalls: { readonly resourceId: CaseToolScope['context']['baseRevisions'][number]['resourceId']; readonly revisionId: NonNullable<CaseToolScope['context']['baseRevisions'][number]['revisionId']> }[] = []
  return {
    artifacts: store,
    objectBytes,
    candidateCalls,
    validationCalls,
    revisionCalls,
    scopeFor(overrides = {}): CaseToolScope {
      const matterId = brandString<CaseToolScope['matterId']>(overrides.matterId ?? defaultMatter)
      const context: CaseToolScope['context'] = {
        kind: 'patent-case.operation',
        operationId: brandString<CaseToolScope['context']['operationId']>('operation_11111111111111111111111111111111'),
        requestDigest: brandString<CaseToolScope['context']['requestDigest']>(`sha256:${'1'.repeat(64)}`),
        principal: {
          actorId: brandString<CaseToolScope['context']['principal']['actorId']>('actor_11111111111111111111111111111111'),
          deviceId: brandString<CaseToolScope['context']['principal']['deviceId']>('device_22222222222222222222222222222222'),
        },
        matterId,
        projectId: null,
        baseRevisions: [],
        restrictionGeneration: overrides.restrictionGeneration ?? 0,
        action: overrides.action ?? 'figure.tool',
      }
      return {
        context,
        matterId,
        projectId: null,
        workspaceRoot: '/managed-workspace',
        baseRevisions: [],
        restrictionGeneration: context.restrictionGeneration,
        action: context.action,
        artifacts: store,
        artifactRefs: [],
        async readObject(digest) {
          const bytes = objectBytes.get(String(digest))
          if (bytes === undefined) throw new Error(`missing object ${String(digest)}`)
          return {
            matterId,
            digest,
            byteLength: bytes.byteLength,
            bytes,
          }
        },
        async readRevision(resourceId, revisionId) {
          revisionCalls.push({ resourceId, revisionId })
          const bytes = objectBytes.get(String(revisionId)) ?? encoder.encode('revision')
          return {
            matterId,
            recordId: brandString<Awaited<ReturnType<CaseToolScope['readRevision']>>['recordId']>(
              `sha256:${'4'.repeat(64)}`,
            ),
            resourceId,
            revisionId,
            parentRevisionIds: [],
            domainRecordIds: [],
            snapshotDigest: brandString<Awaited<ReturnType<CaseToolScope['readRevision']>>['snapshotDigest']>(
              `sha256:${'5'.repeat(64)}`,
            ),
            mediaType: 'text/plain',
            byteLength: bytes.byteLength,
            bytes,
          }
        },
        async putObject(content) {
          const bytes = typeof content === 'string' ? encoder.encode(content) : content
          const digest = brandString<Awaited<ReturnType<CaseToolScope['putObject']>>['digest']>(
            contentDigest(bytes),
          )
          objectBytes.set(String(digest), bytes)
          return {
            digest,
            byteLength: bytes.byteLength,
          }
        },
        async readValidations() {
          return []
        },
        async readGateValidations() {
          return []
        },
        async putValidation(write) {
          validationCalls.push(write)
          return {
            recordId: brandString<Awaited<ReturnType<CaseToolScope['putValidation']>>['recordId']>(
              `sha256:${'3'.repeat(64)}`,
            ),
            validationId: write.validationId ?? 'validation_11111111111111111111111111111111',
            restrictionGeneration: context.restrictionGeneration,
          }
        },
        async putOperationEvidence(name, text) {
          return store.putContentAddressed(name, text)
        },
        async registerCandidate(options = {}) {
          candidateCalls.push(options)
          return {
            status: 'recorded' as const,
            candidateId: brandString<Awaited<ReturnType<CaseToolScope['registerCandidate']>>['candidateId']>(
              'candidate_11111111111111111111111111111111',
            ),
            candidateRecordId: brandString<Awaited<ReturnType<CaseToolScope['registerCandidate']>>['candidateRecordId']>(
              `sha256:${'2'.repeat(64)}`,
            ),
            artifactRefs: [...store.texts.keys()],
          }
        },
      }
    },
  }
}

/** Seed one minimal managed PDIR v2 artifact and its SVG object. */
export async function seedManagedPdirArtifact(
  port: MemoryFigurePort,
  scope: CaseToolScope,
  svgText: string,
): Promise<{
  readonly artifact: DrawingArtifact
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly svgSha256: string
}> {
  const svgSha256 = sha256Hex(svgText)
  port.objectBytes.set(`sha256:${svgSha256}`, encoder.encode(svgText))
  const svgRef: SourceContentRef = {
    ref: `figure-sources/${svgSha256}.svg`,
    sha256: svgSha256,
    mediaType: 'image/svg+xml',
  }
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: brandString<CaseId>(String(scope.matterId)),
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: brandString<FigureId>('fig-1'),
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  const artifact = buildDrawingArtifactV2({
    pdir,
    figureId: brandString<FigureId>('fig-1'),
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    configDigest: 'e'.repeat(64),
    ruleVersion: '1',
    chain: { checkedSvgSha256: svgSha256, deliveredSvgSha256: svgSha256 },
    supportingEvidence: [svgRef],
  })
  const stored = await scope.artifacts.putContentAddressed('drawing_artifact', serializeDrawingArtifactV2(artifact).text)
  return {
    artifact,
    artifactRef: stored.ref,
    artifactDigest: artifact.digests.artifactDigest,
    svgSha256,
  }
}
