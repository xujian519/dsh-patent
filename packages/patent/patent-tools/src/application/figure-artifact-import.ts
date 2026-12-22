/**
 * Workspace import of PDIR v2 figure artifacts into staged project-scoped resources.
 *
 * Import validates pointer, artifact, and source files without writing a projection.
 * A later handoff commit publishes the staged resource revisions atomically.
 * @module @deepseek-ai/dsh-patent-tools/application/figure-artifact-import
 */

import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseHostWriter,
  CandidateId,
  Digest,
  MatterId,
  OperationContext,
  OperationId,
  ProjectId,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  contentDigest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  FigureHandoffError,
  isJsonRecord,
  parseDrawingArtifactJson,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type {
  FigureSourceCurrentPointer,
  FigureSourcePointerRef,
} from '../figure/pdir/source-store.ts'
import { APPLICATION_CASE_READ_OPTIONS, assertCaseToolProducer, serviceProducer } from './managed-records.ts'
import { ApplicationProjectService } from './project-service.ts'
import { resolveFigureCompatibility } from './compatibility-service.ts'
import { validateImportedFigureContent } from './figure-artifact-content.ts'
import type { ImportedFigureArtifact, ImportedFigureSource } from './figure-artifact-types.ts'
import { figureWorkspacePathSegments, readWorkspaceFigureFile } from './figure-workspace-file.ts'

/** Runtime inputs for one per-call figure artifact import service. */
export interface FigureArtifactImportServiceOptions {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly producer: CaseToolProducer
  /** Optional writer seam for fault-injection tests; defaults to the live case host writer. */
  readonly writer?: CaseHostWriter
  /** Optional clock seam for deterministic tests. */
  readonly now?: () => Date
}

/** Workspace-relative current pointer paths to import into one application project. */
export interface ImportFigureArtifactsRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly pointers: readonly string[]
}

/** Staged project-scoped figure resources and the import candidate that names them. */
export interface ImportFigureArtifactsResult {
  readonly status: 'staged' | 'replayed'
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly operationId: OperationId
  readonly figures: readonly ImportedFigureArtifact[]
  readonly candidateId: CandidateId
  readonly candidateRecordId: Digest
}

const FIGURE_DOMAIN_TYPES = {
  artifact: 'patent.figure.artifact',
  input: 'patent.figure.input',
  geometry: 'patent.figure.geometry',
  svg: 'patent.figure.svg',
  specification: 'patent.figure.specification',
} as const

type FigureSlot = keyof typeof FIGURE_DOMAIN_TYPES
const SHA256_PATTERN = /^[0-9a-f]{64}$/u
const ARTIFACT_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/u
const PANEL_SUFFIX_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/u

const SOURCE_MEDIA_TYPES: Readonly<Record<FigureSlot, string>> = {
  artifact: 'application/json',
  input: 'application/json',
  geometry: 'application/json',
  svg: 'image/svg+xml',
  specification: 'text/plain',
}

interface PlannedContent {
  readonly ref: string
  readonly sha256?: string
  readonly domainType: string
  readonly mediaType: string
  readonly bytes: Uint8Array
  readonly text: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
}

interface PlannedReceipt {
  readonly ref: string
  readonly digest: string
  readonly contentDigest: Digest
  readonly bytes: Uint8Array
  readonly text: string
}

interface PlannedFigure {
  readonly pointerPath: string
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly deliveryEligible?: boolean
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly artifact: PlannedContent
  readonly input: PlannedContent
  readonly geometry: PlannedContent
  readonly svg: PlannedContent
  readonly specification?: PlannedContent
  readonly receipt?: PlannedReceipt
}

interface LocatedContent {
  readonly content: PlannedContent
  readonly resourceRecordId?: Digest
  readonly revisionRecordId?: Digest
  readonly createdAt?: string
}

function derivedId(kind: 'resource' | 'revision', seed: string): string {
  return `${kind}_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

function resourceIdFor(operationId: OperationId, pointerPath: string, slot: FigureSlot): ResourceId {
  return brandString<ResourceId>(derivedId('resource', `patent.figure.import\0${String(operationId)}\0${pointerPath}\0${slot}\0resource`))
}

function revisionIdFor(operationId: OperationId, pointerPath: string, slot: FigureSlot): RevisionId {
  return brandString<RevisionId>(derivedId('revision', `patent.figure.import\0${String(operationId)}\0${pointerPath}\0${slot}\0revision`))
}

function contentsOf(plan: PlannedFigure): readonly PlannedContent[] {
  return [plan.artifact, plan.input, plan.geometry, plan.svg, ...(plan.specification === undefined ? [] : [plan.specification])]
}

function isSafeFigureId(value: string): boolean {
  return /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(value)
}

function parsePointerSource(
  sources: Record<string, unknown>,
  slot: 'input' | 'geometry' | 'svg',
  optional: false,
  pointerPath: string,
): FigureSourcePointerRef
function parsePointerSource(
  sources: Record<string, unknown>,
  slot: 'specification',
  optional: true,
  pointerPath: string,
): FigureSourcePointerRef | undefined
function parsePointerSource(
  sources: Record<string, unknown>,
  slot: 'input' | 'geometry' | 'svg' | 'specification',
  optional: boolean,
  pointerPath: string,
): FigureSourcePointerRef | undefined {
  const value = sources[slot]
  if (value === undefined && optional) return undefined
  if (!isJsonRecord(value)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 ${pointerPath}.${slot} 必须是来源对象`)
  }
  const ref = value['ref']
  const sha256 = value['sha256']
  if (typeof ref !== 'string' || ref.length === 0 || ref.trim() !== ref || /[\0\r\n]/u.test(ref)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 ${pointerPath}.${slot}.ref 不合法`)
  }
  if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 ${pointerPath}.${slot}.sha256 不合法`)
  }
  return { ref, sha256 }
}

function parsePointerFile(text: string, pointerPath: string): FigureSourceCurrentPointer {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针不是合法 JSON：${pointerPath}`, { cause: error })
  }
  if (!isJsonRecord(raw)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针必须是 JSON 对象：${pointerPath}`)
  }
  if (raw['version'] !== 1) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针版本不受支持：${pointerPath}`)
  }
  const caseId = raw['caseId']
  if (typeof caseId !== 'string' || caseId.trim() !== caseId || caseId.length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 caseId 不合法：${pointerPath}`)
  }
  const figureId = raw['figureId']
  if (typeof figureId !== 'string' || !isSafeFigureId(figureId)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 figureId 不合法：${pointerPath}`)
  }
  const figureNumber = raw['figureNumber']
  if (typeof figureNumber !== 'number' || !Number.isInteger(figureNumber) || figureNumber <= 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针图号不合法：${pointerPath}`)
  }
  const panelSuffix = raw['panelSuffix']
  if (panelSuffix !== undefined && (typeof panelSuffix !== 'string' || !PANEL_SUFFIX_PATTERN.test(panelSuffix))) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针面板后缀不合法：${pointerPath}`)
  }
  const artifactRef = raw['artifactRef']
  if (typeof artifactRef !== 'string' || !ARTIFACT_REF_PATTERN.test(artifactRef)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 artifactRef 不合法：${pointerPath}`)
  }
  const artifactDigest = raw['artifactDigest']
  if (typeof artifactDigest !== 'string' || !SHA256_PATTERN.test(artifactDigest)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 artifactDigest 不合法：${pointerPath}`)
  }
  const deliveryEligible = raw['deliveryEligible']
  if (deliveryEligible !== undefined && typeof deliveryEligible !== 'boolean') {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 deliveryEligible 不合法：${pointerPath}`)
  }
  const sources = raw['sources']
  if (!isJsonRecord(sources)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针 sources 不合法：${pointerPath}`)
  }
  const input = parsePointerSource(sources, 'input', false, pointerPath)
  const geometry = parsePointerSource(sources, 'geometry', false, pointerPath)
  const svg = parsePointerSource(sources, 'svg', false, pointerPath)
  const specification = parsePointerSource(sources, 'specification', true, pointerPath)
  const fileName = pointerPath.slice(pointerPath.lastIndexOf('/') + 1)
  if (fileName !== `fig${String(figureNumber)}${panelSuffix ?? ''}.json`) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `附图当前指针文件名与图身份不一致：${pointerPath}`)
  }
  return {
    version: 1,
    caseId: brandString<CaseId>(caseId),
    figureId: brandString<FigureId>(figureId),
    figureNumber,
    ...(panelSuffix === undefined ? {} : { panelSuffix }),
    artifactRef,
    artifactDigest,
    ...(deliveryEligible === undefined ? {} : { deliveryEligible }),
    sources: {
      input,
      geometry,
      svg,
      ...(specification === undefined ? {} : { specification }),
    },
  }
}

async function readFigurePlan(
  workspaceRoot: string,
  operationId: OperationId,
  pointerPath: string,
  compatibilityCaseId: string,
): Promise<PlannedFigure> {
  const pointerMatch = /^(.+)\/figure-sources\/current\/[^/]+\.json$/u.exec(pointerPath)
  if (pointerMatch === null) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图当前指针必须位于 figure-sources/current/：${pointerPath}`)
  }
  const sourceRootParts = figureWorkspacePathSegments(pointerMatch[1] as string, '附图来源根目录')
  const pointerFile = await readWorkspaceFigureFile(workspaceRoot, pointerPath, '附图当前指针')
  const pointer = parsePointerFile(pointerFile.text, pointerPath)
  if (pointer.caseId !== compatibilityCaseId) {
    throw new FigureHandoffError(
      'LEGACY_CASE_ID_CONFLICT',
      `附图指针 caseId ${pointer.caseId} 与案件兼容身份 ${compatibilityCaseId} 不一致`,
    )
  }
  const artifactPath = [...sourceRootParts, 'artifacts', `${pointer.artifactRef}.json`].join('/')
  const artifactFile = await readWorkspaceFigureFile(workspaceRoot, artifactPath, 'PDIR v2 artifact')
  const readSource = async (source: { readonly ref: string; readonly sha256: string }, slot: FigureSlot): Promise<PlannedContent> => {
    const sourceSegments = figureWorkspacePathSegments(source.ref, `${slot} 来源`)
    const file = await readWorkspaceFigureFile(workspaceRoot, [...sourceRootParts, ...sourceSegments].join('/'), `${slot} 来源`)
    const resourceId = resourceIdFor(operationId, pointerPath, slot)
    return {
      ref: source.ref,
      sha256: source.sha256,
      domainType: FIGURE_DOMAIN_TYPES[slot],
      mediaType: SOURCE_MEDIA_TYPES[slot],
      bytes: file.bytes,
      text: file.text,
      resourceId,
      revisionId: revisionIdFor(operationId, pointerPath, slot),
      snapshotDigest: contentDigest(file.bytes),
    }
  }
  const artifactResourceId = resourceIdFor(operationId, pointerPath, 'artifact')
  const artifactRevisionId = revisionIdFor(operationId, pointerPath, 'artifact')
  const artifactContent: PlannedContent = {
    ref: pointer.artifactRef,
    domainType: FIGURE_DOMAIN_TYPES.artifact,
    mediaType: SOURCE_MEDIA_TYPES.artifact,
    bytes: artifactFile.bytes,
    text: artifactFile.text,
    resourceId: artifactResourceId,
    revisionId: artifactRevisionId,
    snapshotDigest: contentDigest(artifactFile.bytes),
  }
  const input = await readSource(pointer.sources.input, 'input')
  const geometry = await readSource(pointer.sources.geometry, 'geometry')
  const svg = await readSource(pointer.sources.svg, 'svg')
  const specification = pointer.sources.specification === undefined
    ? undefined
    : await readSource(pointer.sources.specification, 'specification')
  const sourceRef = (content: PlannedContent): ImportedFigureSource => ({
    ref: content.ref,
    sha256: content.sha256 as string,
    resource: { resourceId: content.resourceId, revisionId: content.revisionId, snapshotDigest: content.snapshotDigest },
  })
  const figure: ImportedFigureArtifact = {
    figureId: pointer.figureId,
    figureNumber: pointer.figureNumber,
    ...(pointer.panelSuffix === undefined ? {} : { panelSuffix: pointer.panelSuffix }),
    ...(pointer.deliveryEligible === undefined ? {} : { deliveryEligible: pointer.deliveryEligible }),
    artifactRef: pointer.artifactRef,
    artifactDigest: pointer.artifactDigest,
    artifact: { resourceId: artifactResourceId, revisionId: artifactRevisionId, snapshotDigest: artifactContent.snapshotDigest },
    sources: {
      input: sourceRef(input),
      geometry: sourceRef(geometry),
      svg: sourceRef(svg),
      ...(specification === undefined ? {} : { specification: sourceRef(specification) }),
    },
  }
  validateImportedFigureContent({
    expected: figure,
    compatibilityCaseId,
    artifactText: artifactFile.text,
    inputText: input.text,
    geometryText: geometry.text,
    svgText: svg.text,
    ...(specification === undefined ? {} : { specificationText: specification.text }),
  })
  const receiptRef = parseDrawingArtifactJson(artifactFile.text).pdir.document.semanticConfirmation?.approvalReceiptRef
  const receipt = receiptRef === undefined
    ? undefined
    : await readFigureReceiptPlan(workspaceRoot, sourceRootParts, receiptRef)
  return {
    pointerPath,
    figureId: figure.figureId,
    figureNumber: figure.figureNumber,
    ...(figure.panelSuffix === undefined ? {} : { panelSuffix: figure.panelSuffix }),
    ...(figure.deliveryEligible === undefined ? {} : { deliveryEligible: figure.deliveryEligible }),
    artifactRef: figure.artifactRef,
    artifactDigest: figure.artifactDigest,
    artifact: artifactContent,
    input,
    geometry,
    svg,
    ...(specification === undefined ? {} : { specification }),
    ...(receipt === undefined ? {} : { receipt }),
  }
}

async function readFigureReceiptPlan(
  workspaceRoot: string,
  sourceRootParts: readonly string[],
  receiptRef: string,
): Promise<PlannedReceipt> {
  const digest = receiptRef.slice('figure_review@'.length)
  const receiptPath = [...sourceRootParts, 'artifacts', `${receiptRef}.json`].join('/')
  const file = await readWorkspaceFigureFile(workspaceRoot, receiptPath, '附图审批回执')
  if (sha256Hex(file.text) !== digest) {
    throw new PatentCaseProtocolError('DIGEST_MISMATCH', `附图审批回执正文摘要与 ${receiptRef} 不符`)
  }
  return {
    ref: receiptRef,
    digest,
    contentDigest: contentDigest(file.bytes),
    bytes: file.bytes,
    text: file.text,
  }
}

type ValidRecordState = Extract<PatentCaseProjection['records'][number], { readonly status: 'valid' }>
interface FoundResourceRecord {
  readonly id: Digest
  readonly createdAt: string
  readonly body: Extract<ValidRecordState['record'], { readonly kind: 'case.resource' }>['body']
}
interface FoundRevisionRecord {
  readonly id: Digest
  readonly createdAt: string
  readonly body: Extract<ValidRecordState['record'], { readonly kind: 'case.revision' }>['body']
}

function validResourceRecords(projection: PatentCaseProjection, resourceId: ResourceId): readonly FoundResourceRecord[] {
  const records: FoundResourceRecord[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.resource') continue
    if (state.record.body.resourceId !== resourceId) continue
    records.push({ id: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body })
  }
  return records
}

function validRevisionRecords(projection: PatentCaseProjection, revisionId: RevisionId): readonly FoundRevisionRecord[] {
  const records: FoundRevisionRecord[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.revision') continue
    if (state.record.body.revisionId !== revisionId) continue
    records.push({ id: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body })
  }
  return records
}

function verifyExistingContent(
  projection: PatentCaseProjection,
  content: PlannedContent,
): { readonly resourceRecordId?: Digest; readonly revisionRecordId?: Digest; readonly createdAt?: string } {
  const resource = validResourceRecords(projection, content.resourceId)[0]
  const revision = validRevisionRecords(projection, content.revisionId)[0]
  const existing = resource ?? revision
  return {
    ...(resource === undefined ? {} : { resourceRecordId: resource.id }),
    ...(revision === undefined ? {} : { revisionRecordId: revision.id }),
    ...(existing === undefined ? {} : { createdAt: existing.createdAt }),
  }
}

function normalizeImportPointers(pointers: readonly string[]): readonly string[] {
  if (pointers.length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '附图导入至少需要一个当前指针')
  }
  const normalized = pointers.map(path => figureWorkspacePathSegments(path, '附图当前指针路径').join('/')).sort()
  if (new Set(normalized).size !== normalized.length) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '附图导入指针路径不得重复')
  }
  return normalized
}

async function readImportPlans(
  workspaceRoot: string,
  operationId: OperationId,
  pointers: readonly string[],
  compatibilityCaseId: string,
): Promise<PlannedFigure[]> {
  const plans: PlannedFigure[] = []
  for (const pointerPath of pointers) {
    plans.push(await readFigurePlan(workspaceRoot, operationId, pointerPath, compatibilityCaseId))
  }
  plans.sort((left, right) => String(left.figureId).localeCompare(String(right.figureId)))
  const figureIds = new Set<string>()
  const figureKeys = new Set<string>()
  for (const plan of plans) {
    const key = `${String(plan.figureNumber)}\0${plan.panelSuffix ?? ''}`
    if (figureIds.has(String(plan.figureId)) || figureKeys.has(key)) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '附图当前指针包含重复图身份或图号')
    }
    figureIds.add(String(plan.figureId))
    figureKeys.add(key)
  }
  return plans
}

function locateExistingContent(projection: PatentCaseProjection, plans: readonly PlannedFigure[]): LocatedContent[] {
  const located: LocatedContent[] = []
  for (const plan of plans) {
    for (const content of contentsOf(plan)) {
      located.push({ content, ...verifyExistingContent(projection, content) })
    }
  }
  return located
}

interface WrittenLocatedContent {
  readonly recordDigests: ReadonlySet<Digest>
  readonly receiptRecordIds: ReadonlyMap<string, Digest>
}

function findExistingReceiptRecord(
  projection: PatentCaseProjection,
  receipt: PlannedReceipt,
): { readonly id: Digest; readonly createdAt: string } | undefined {
  let found: { readonly id: Digest; readonly createdAt: string } | undefined
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== ARTIFACT_RECORD_KIND) continue
    const body = state.record.body
    if (body['artifactName'] !== 'figure_review' || body['ref'] !== receipt.ref
      || body['contentDigest'] !== receipt.contentDigest) continue
    if (found !== undefined) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `附图审批回执 ${receipt.ref} 已存在多条制品记录`)
    }
    found = { id: brandString<Digest>(state.id), createdAt: state.record.createdAt }
  }
  return found
}

async function writeLocatedContent(input: {
  readonly writer: CaseHostWriter
  readonly context: OperationContext
  readonly workspaceRoot: string
  readonly projectId: ProjectId
  readonly operationId: OperationId
  readonly createdAt: string
  readonly producer: RecordProducer
  readonly projection: PatentCaseProjection
  readonly located: readonly LocatedContent[]
  readonly plans: readonly PlannedFigure[]
}): Promise<WrittenLocatedContent> {
  const recordDigests = new Set<Digest>()
  const receiptRecordIds = new Map<string, Digest>()
  for (const item of input.located) {
    if (item.resourceRecordId === undefined) {
      await input.writer.putCaseObject(input.context, input.workspaceRoot, item.content.bytes)
      const writtenResource = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt: input.createdAt,
        producer: input.producer,
        body: {
          resourceId: item.content.resourceId,
          scope: 'project',
          projectId: input.projectId,
          domainType: item.content.domainType,
          operationId: input.operationId,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      recordDigests.add(writtenResource.digest)
    } else {
      recordDigests.add(item.resourceRecordId)
    }
    if (item.revisionRecordId === undefined) {
      const writtenRevision = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.revision',
        createdAt: input.createdAt,
        producer: input.producer,
        body: {
          revisionId: item.content.revisionId,
          resourceId: item.content.resourceId,
          parentRevisionIds: [],
          snapshotDigest: item.content.snapshotDigest,
          mediaType: item.content.mediaType,
          byteLength: item.content.bytes.byteLength,
          domainRecordIds: [],
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      recordDigests.add(writtenRevision.digest)
    } else {
      recordDigests.add(item.revisionRecordId)
    }
  }
  const receipts = new Map<string, PlannedReceipt>()
  for (const plan of input.plans) {
    if (plan.receipt !== undefined) receipts.set(plan.receipt.ref, plan.receipt)
  }
  for (const receipt of receipts.values()) {
    const existing = findExistingReceiptRecord(input.projection, receipt)
    if (existing !== undefined) {
      receiptRecordIds.set(receipt.ref, existing.id)
      recordDigests.add(existing.id)
      continue
    }
    await input.writer.putCaseObject(input.context, input.workspaceRoot, receipt.bytes)
    const written = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt: input.createdAt,
      producer: input.producer,
      body: {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref: receipt.ref,
        digest: receipt.digest,
        contentDigest: receipt.contentDigest,
        bytes: receipt.bytes.byteLength,
        mediaType: 'application/json',
        operationId: input.operationId,
        createdAt: input.createdAt,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    receiptRecordIds.set(receipt.ref, written.digest)
    recordDigests.add(written.digest)
  }
  return { recordDigests, receiptRecordIds }
}

function buildImportedFigures(
  plans: readonly PlannedFigure[],
  receiptRecordIds: ReadonlyMap<string, Digest>,
): readonly ImportedFigureArtifact[] {
  return plans.map((plan): ImportedFigureArtifact => {
    const source = (item: PlannedContent): ImportedFigureSource => ({
      ref: item.ref,
      sha256: item.sha256 as string,
      resource: { resourceId: item.resourceId, revisionId: item.revisionId, snapshotDigest: item.snapshotDigest },
    })
    const receipt = plan.receipt
    return {
      figureId: plan.figureId,
      figureNumber: plan.figureNumber,
      ...(plan.panelSuffix === undefined ? {} : { panelSuffix: plan.panelSuffix }),
      ...(plan.deliveryEligible === undefined ? {} : { deliveryEligible: plan.deliveryEligible }),
      artifactRef: plan.artifactRef,
      artifactDigest: plan.artifactDigest,
      artifact: {
        resourceId: plan.artifact.resourceId,
        revisionId: plan.artifact.revisionId,
        snapshotDigest: plan.artifact.snapshotDigest,
      },
      sources: {
        input: source(plan.input),
        geometry: source(plan.geometry),
        svg: source(plan.svg),
        ...(plan.specification === undefined ? {} : { specification: source(plan.specification) }),
      },
      ...(receipt === undefined
        ? {}
        : {
          receipt: {
            ref: receipt.ref,
            contentDigest: receipt.contentDigest,
            recordId: receiptRecordIds.get(receipt.ref) as Digest,
          },
        }),
    }
  })
}

/**
 * Per-call service that stages workspace PDIR v2 figures as project-scoped resources.
 */
export class FigureArtifactImportService {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: CaseToolProducer
  private readonly writer: CaseHostWriter
  private readonly now: () => Date

  /**
   * @param options - Authorized case service, workspace, producer, and optional writer seam.
   */
  constructor(options: FigureArtifactImportServiceOptions) {
    const workspaceRoot = options.workspaceRoot.trim()
    if (workspaceRoot === '') {
      throw new PatentCaseProtocolError('RECORD_INVALID', '附图导入需要非空的已授权工作目录')
    }
    assertCaseToolProducer(options.producer, '附图导入')
    this.patentCase = options.patentCase
    this.workspaceRoot = resolve(workspaceRoot)
    this.producer = options.producer
    this.writer = options.writer ?? createCaseHostWriter(options.patentCase)
    this.now = options.now ?? (() => new Date())
  }

  /**
   * Validate workspace pointer files and stage their figure resources without a projection commit.
   * @param request - Operation, project, and workspace-relative current pointer paths.
   * @param signal - Optional cancellation signal checked before durable writes.
   * @returns Staged figure resource references and the recorded candidate identity.
   */
  async importFigureArtifacts(
    request: ImportFigureArtifactsRequest,
    signal?: AbortSignal,
  ): Promise<ImportFigureArtifactsResult> {
    signal?.throwIfAborted()
    const pointers = normalizeImportPointers(request.pointers)
    const project = await new ApplicationProjectService({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      producer: this.producer,
    }).readProject(request.matterId, request.projectId)
    if (project === undefined) {
      throw new FigureHandoffError('PROJECT_NOT_FOUND', `项目 ${String(request.projectId)} 尚未登记`)
    }
    const compatibility = await resolveFigureCompatibility({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      matterId: request.matterId,
    })
    const plans = await readImportPlans(
      this.workspaceRoot,
      request.operationId,
      pointers,
      compatibility.compatibility.legacyCaseId,
    )
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      request.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const requestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.figure.artifacts.import',
      matterId: request.matterId,
      projectId: request.projectId,
      legacyCaseId: compatibility.compatibility.legacyCaseId,
      pointers,
    })
    const baseRevisions = [...new Set(plans.flatMap(plan => contentsOf(plan).map(content => content.resourceId)))]
      .map(resourceId => ({ resourceId, revisionId: null }))
    const started = await this.patentCase.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions,
      restrictionGeneration: projection.restrictionGeneration,
      action: 'figure.artifacts.import',
    })
    signal?.throwIfAborted()
    return this.writer.withCaseWriteTransaction(started.context, this.workspaceRoot, async () => {
      const currentProjection = await this.patentCase.readCaseProjection(
        this.workspaceRoot,
        request.matterId,
        APPLICATION_CASE_READ_OPTIONS,
      )
      if (currentProjection.restrictionGeneration !== started.context.restrictionGeneration) {
        throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续登记旧代次的附图导入')
      }
      const currentCompatibility = await resolveFigureCompatibility({
        patentCase: this.patentCase,
        workspaceRoot: this.workspaceRoot,
        matterId: request.matterId,
      })
      if (currentCompatibility.compatibility.legacyCaseId !== compatibility.compatibility.legacyCaseId) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '案件兼容身份已变化，不能继续重放该导入操作')
      }
      const located = locateExistingContent(currentProjection, plans)
      const existingCreatedAt = located.find(item => item.createdAt !== undefined)?.createdAt
      const createdAt = existingCreatedAt ?? this.now().toISOString()
      const producer = serviceProducer(started.context, this.producer)
      signal?.throwIfAborted()
      const written = await writeLocatedContent({
        writer: this.writer,
        context: started.context,
        workspaceRoot: this.workspaceRoot,
        projectId: request.projectId,
        operationId: request.operationId,
        createdAt,
        producer,
        projection: currentProjection,
        located,
        plans,
      })
      signal?.throwIfAborted()
      const candidate = await this.writer.registerCaseCandidate(started.context, this.workspaceRoot, {
        createdAt,
        producer,
        targets: baseRevisions.map(ref => ({ resourceId: ref.resourceId, baseRevisionId: null })),
        artifactDigests: [...new Set(located.map(item => item.content.snapshotDigest))].sort(),
        domainRecordIds: [...written.recordDigests].sort(),
        inputRefs: [...new Set([
          ...pointers,
          ...plans.map(plan => plan.artifactRef),
          ...plans.flatMap(plan => [
            plan.input.ref,
            plan.geometry.ref,
            plan.svg.ref,
            ...(plan.specification === undefined ? [] : [plan.specification.ref]),
            ...(plan.receipt === undefined ? [] : [plan.receipt.ref]),
          ]),
        ])].sort(),
      })
      const figures = buildImportedFigures(plans, written.receiptRecordIds)
      return {
        status: candidate.status === 'replayed' ? 'replayed' : 'staged',
        matterId: request.matterId,
        projectId: request.projectId,
        operationId: request.operationId,
        figures,
        candidateId: candidate.candidateId,
        candidateRecordId: candidate.candidateRecordId,
      }
    })
  }
}
