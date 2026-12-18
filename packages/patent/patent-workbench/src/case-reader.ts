/**
 * Read-only filesystem reader for patent figure workbench cases.
 *
 * The reader resolves case ids inside one configured root, reads only the
 * immutable pointers, artifacts, and content-addressed sources under that
 * case, recomputes checks without any approval shortcut, and never writes to
 * the case directory. Every path crossing the filesystem is confined to the
 * resolved case root and rejects escape attempts with PATH_NOT_ALLOWED.
 * @module @deepseek-ai/dsh-patent-workbench/case-reader
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import {
  artifactRef,
  parseDrawingArtifactJson,
  resolveConfinedPath,
  sha256Hex,
  WORKBENCH_DTO_V1,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationType,
  CaseId,
  CaseSummary,
  DrawingArtifact,
  FigureCaseSnapshot,
  FigureId,
  PdirGeometry,
  WorkbenchCapability,
  WorkbenchCurrentVersion,
  WorkbenchFigureChecks,
  WorkbenchSourceDigest,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { FigureSourceCurrentPointer } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import {
  assertGeometryMatchesPdir, buildPdirFigureChecks, parsePdirGeometryJson, resolveSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-tools/figure/checks'
import { WorkbenchReadError } from './errors.ts'
import { buildFigureIssues } from './figure-issues.ts'
import type {
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

/** Stable read-only capability list; unavailable capabilities always carry a reason. */
const CAPABILITIES: readonly WorkbenchCapability[] = [
  { name: 'read-only', available: true },
  { name: 'restricted-edit', available: false, reason: '受限标注编辑尚未上线' },
  { name: 'b3-reduced-copy-review', available: false, reason: '缩印预览仅作视觉辅助，正式缩印复核尚未实现' },
  { name: 'b4-finished-document-review', available: false, reason: '尚未对照成品 DOCX 复核' },
  { name: 'd4-coverage-matrix', available: false, reason: '技术特征覆盖矩阵尚未实现' },
  { name: 'mechanical-structure', available: false, reason: '结构线稿正式图尚未接入' },
  { name: 'mechanical-assembly', available: false, reason: '装配图正式落版尚未接入' },
  { name: 'electronic-delivery', available: false, reason: '电子交付尚未实现' },
  { name: 'native-xml-delivery', available: false, reason: '原生 XML 输出尚未实现' },
]

/** Human-readable limitation lines mirrored from unavailable capabilities. */
const LIMITATIONS: readonly string[] = CAPABILITIES.flatMap(capability =>
  capability.available || capability.reason === undefined ? [] : [capability.reason])

/** Current pointer file name for a figure identity. */
function pointerStem(figureNumber: number, panelSuffix?: string): string {
  return `fig${String(figureNumber)}${panelSuffix ?? ''}`
}

/** Validate a case id as one safe directory segment with no traversal. */
function assertCaseId(caseId: string): void {
  const safe = typeof caseId === 'string'
    && caseId.length > 0
    && caseId.length <= 200
    && caseId.trim() === caseId
    && /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(caseId)
    && !caseId.includes('..')
  if (!safe) {
    throw new WorkbenchReadError(
      'INVALID_CASE_ID',
      `案号不合法：${JSON.stringify(caseId)}；只接受单段案卷目录名`,
    )
  }
}

/** Validate a figure id as one safe identifier and reject path forms. */
function assertFigureId(figureId: string): void {
  if (/[\\/]/.test(figureId) || figureId.includes('..') || figureId.includes('\0')) {
    throw new WorkbenchReadError('PATH_NOT_ALLOWED', `图 id 不允许包含路径片段：${JSON.stringify(figureId)}`)
  }
  if (typeof figureId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(figureId)) {
    throw new WorkbenchReadError('INVALID_FIGURE_ID', `图 id 不合法：${JSON.stringify(figureId)}`)
  }
}

/** Validate an immutable drawing artifact reference. */
function assertArtifactRef(ref: string): void {
  if (/[\\/]/.test(ref) || ref.includes('..') || ref.includes('\0')) {
    throw new WorkbenchReadError('PATH_NOT_ALLOWED', `制品引用不允许包含路径片段：${JSON.stringify(ref)}`)
  }
  if (!/^drawing_artifact@[0-9a-f]{64}$/.test(ref)) {
    throw new WorkbenchReadError('INVALID_INPUT', `制品引用不合法：${JSON.stringify(ref)}`)
  }
}

/** Minimal validated case manifest persisted beside its immutable figure sources. */
type CaseManifest = {
  readonly caseId: string
  readonly title?: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
}

/** Verified optional source text. */
type VerifiedSource = {
  readonly present: boolean
  readonly text?: string
  readonly bytes?: number
}

/** Detached snapshot data read from one artifact and its sources. */
type SnapshotSources = {
  readonly geometry?: PdirGeometry
  readonly svgText?: string
  readonly svgBytes?: number
  readonly specificationText?: string
  readonly sourceDigests: readonly WorkbenchSourceDigest[]
}

/** Convert an unknown caught value to a message. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a filesystem error means the path is absent. */
function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Read-only reader over one configured case root.
 */
export class WorkbenchCaseReader {
  private readonly root: string | undefined

  /**
   * @param caseRoot - Directory containing `<caseId>/` case directories; blank/absent enables an empty workbench.
   */
  constructor(caseRoot?: string) {
    const trimmed = caseRoot?.trim()
    this.root = trimmed === undefined || trimmed === '' ? undefined : resolve(trimmed)
  }

  /**
   * List every loadable case in deterministic name order.
   * @param signal - Optional cancellation signal checked before each case.
   * @returns case summaries; directories without a case manifest are ignored.
   */
  async listCaseSummaries(signal?: AbortSignal): Promise<readonly CaseSummary[]> {
    if (this.root === undefined) return []
    let entries
    try {
      entries = await readdir(this.root, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) return []
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件根目录不可读：${errorMessage(error)}`)
    }
    const summaries: CaseSummary[] = []
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      signal?.throwIfAborted()
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      try {
        summaries.push(await this.readCaseSummary(entry.name, signal))
      } catch (error) {
        if (error instanceof WorkbenchReadError && error.workbenchError.code === 'CASE_NOT_FOUND') continue
        throw error
      }
    }
    return summaries
  }

  /**
   * Read one case summary.
   * @param caseId - Case directory name.
   * @param signal - Optional cancellation signal.
   * @returns versioned case summary with current figure pointers.
   */
  async readCaseSummary(caseId: string, signal?: AbortSignal): Promise<CaseSummary> {
    assertCaseId(caseId)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const figureNumbers = [...new Set(pointers.map(pointer => pointer.figureNumber))].sort((a, b) => a - b)
    const currentVersions: WorkbenchCurrentVersion[] = pointers.map(pointer => ({
      figureNumber: pointer.figureNumber,
      figureId: pointer.figureId,
      artifactRef: pointer.artifactRef,
      artifactDigest: pointer.artifactDigest,
    }))
    return {
      version: WORKBENCH_DTO_V1,
      caseId: caseId as CaseId,
      ...(manifest.title === undefined ? {} : { title: manifest.title }),
      applicationType: manifest.applicationType,
      figureNumbers,
      ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
      currentVersions,
      capabilities: CAPABILITIES,
      limitations: LIMITATIONS,
    }
  }

  /**
   * Read the current immutable snapshot of one figure.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns versioned figure snapshot with checks and located issues.
   */
  async readFigureSnapshot(caseId: string, figureId: string, signal?: AbortSignal): Promise<FigureCaseSnapshot> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const { caseDir, manifest, pointers, pointer, artifact } = await this.readCurrentFigure(caseId, figureId, signal)
    if (artifact.digests.artifactDigest !== pointer.artifactDigest || artifact.figureNumber !== pointer.figureNumber) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${figureId} 的当前指针与 artifact 身份不一致`)
    }
    return this.buildSnapshot({
      caseId,
      caseDir,
      manifest,
      artifact,
      pointer,
      figureNumbers: pointers.map(candidate => candidate.figureNumber),
    })
  }

  /**
   * Read one historical immutable snapshot by artifact ref.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param ref - Immutable `drawing_artifact@<sha256>` reference.
   * @param signal - Optional cancellation signal.
   * @returns versioned figure snapshot for that artifact.
   */
  async readFigureVersionSnapshot(
    caseId: string,
    figureId: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<FigureCaseSnapshot> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    assertArtifactRef(ref)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
    const figures = pointers.filter(pointer => pointer.figureId === figureId)
    const figureNumbers = figures.length > 0
      ? pointers.map(pointer => pointer.figureNumber)
      : [artifact.figureNumber]
    return this.buildSnapshot({
      caseId,
      caseDir,
      manifest,
      artifact,
      figureNumbers,
    })
  }

  /**
   * List the immutable artifact versions present for one figure.
   * @param caseId - Case directory name.
   * @param figureId - Figure id.
   * @returns current version first, then historical versions in digest order.
   */
  async listFigureVersions(caseId: string, figureId: string): Promise<readonly WorkbenchFigureVersion[]> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const caseDir = await this.resolveCaseDir(caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const current = pointers.find(pointer => pointer.figureId === figureId)
    if (current === undefined) {
      throw new WorkbenchReadError('FIGURE_NOT_FOUND', `案件 ${caseId} 找不到当前图 ${figureId}`)
    }
    const dir = this.confine('artifacts', caseDir, '制品目录')
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (isMissing(error)) {
        return [{ artifactRef: current.artifactRef, artifactDigest: current.artifactDigest, evidenceGrade: 'pdir', current: true }]
      }
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品目录不可读：${errorMessage(error)}`)
    }
    const versions: WorkbenchFigureVersion[] = []
    for (const name of names.sort()) {
      const match = /^(drawing_artifact@[0-9a-f]{64})\.json$/.exec(name)
      if (match === null) continue
      const ref = match[1] as string
      try {
        const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
        versions.push({
          artifactRef: ref,
          artifactDigest: artifact.digests.artifactDigest,
          evidenceGrade: 'pdir',
          current: ref === current.artifactRef,
        })
      } catch (error) {
        if (error instanceof WorkbenchReadError
          && (error.workbenchError.code === 'CROSS_CASE_REFERENCE' || error.workbenchError.code === 'ARTIFACT_UNREADABLE')) {
          continue
        }
        throw error
      }
    }
    versions.sort((left, right) => {
      if (left.current !== right.current) return left.current ? -1 : 1
      return left.artifactRef.localeCompare(right.artifactRef)
    })
    if (!versions.some(version => version.current)) {
      versions.unshift({
        artifactRef: current.artifactRef,
        artifactDigest: current.artifactDigest,
        evidenceGrade: 'pdir',
        current: true,
      })
    }
    return versions
  }

  /**
   * Read the current version's SVG media payload.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns SVG text bound to the artifact delivery hash.
   */
  async readFigureMedia(caseId: string, figureId: string, signal?: AbortSignal): Promise<WorkbenchFigureMediaPayload> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const { caseDir, pointer, artifact } = await this.readCurrentFigure(caseId, figureId, signal)
    return this.mediaPayload(caseId, caseDir, artifact, pointer)
  }

  /** Resolve the current pointer and immutable artifact for one figure. */
  private async readCurrentFigure(caseId: string, figureId: string, signal?: AbortSignal): Promise<{
    readonly caseDir: string
    readonly manifest: CaseManifest
    readonly pointers: readonly FigureSourceCurrentPointer[]
    readonly pointer: FigureSourceCurrentPointer
    readonly artifact: DrawingArtifact
  }> {
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const pointer = pointers.find(candidate => candidate.figureId === figureId)
    if (pointer === undefined) {
      throw new WorkbenchReadError('FIGURE_NOT_FOUND', `案件 ${caseId} 找不到当前图 ${figureId}`)
    }
    const artifact = await this.readArtifact(caseDir, caseId, figureId, pointer.artifactRef)
    return { caseDir, manifest, pointers, pointer, artifact }
  }

  /**
   * Read one historical version's SVG media payload.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param ref - Immutable artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns SVG text bound to that artifact's delivery hash.
   */
  async readFigureVersionMedia(
    caseId: string,
    figureId: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<WorkbenchFigureMediaPayload> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    assertArtifactRef(ref)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
    return this.mediaPayload(caseId, caseDir, artifact)
  }

  /**
   * Resolve one specification paragraph for an issue's citation.
   * @param caseId - Case directory name.
   * @param paragraphRef - `章节#序号` or `[0012]` locator.
   * @returns found flag and paragraph text when resolvable.
   */
  async readSpecificationParagraph(caseId: string, paragraphRef: string): Promise<WorkbenchSpecificationParagraph> {
    assertCaseId(caseId)
    if (typeof paragraphRef !== 'string' || paragraphRef.length === 0 || paragraphRef.length > 200 || /[\0\r\n]/.test(paragraphRef)) {
      throw new WorkbenchReadError('INVALID_INPUT', `说明书段落定位不合法：${JSON.stringify(paragraphRef)}`)
    }
    const caseDir = await this.resolveCaseDir(caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    for (const pointer of pointers) {
      const specRef = pointer.sources.specification
      if (specRef === undefined) continue
      const source = await this.readVerified(caseDir, specRef.ref, specRef.sha256, '说明书来源', 'missing')
      if (!source.present || source.text === undefined) continue
      const text = resolveSpecificationParagraph(source.text, paragraphRef)
      return {
        version: WORKBENCH_DTO_V1,
        caseId: caseId as CaseId,
        paragraphRef,
        found: text !== undefined,
        ...(text === undefined ? {} : { text }),
      }
    }
    return { version: WORKBENCH_DTO_V1, caseId: caseId as CaseId, paragraphRef, found: false }
  }

  /** Resolve the case directory inside the confined root. */
  private async resolveCaseDir(caseId: string): Promise<string> {
    if (this.root === undefined) {
      throw new WorkbenchReadError('CASE_NOT_FOUND', `未配置案件根目录，找不到案件 ${caseId}`)
    }
    const candidate = this.confine(caseId, this.root, '案号')
    try {
      const info = await stat(candidate)
      if (!info.isDirectory()) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 不是目录`)
    } catch (error) {
      if (error instanceof WorkbenchReadError) throw error
      if (isMissing(error)) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 不存在`)
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件目录不可读：${errorMessage(error)}`)
    }
    return candidate
  }

  /** Resolve a relative path inside one case directory. */
  private confine(path: string, caseDir: string, label: string): string {
    try {
      return resolveConfinedPath(path, caseDir, label, message => new WorkbenchReadError('PATH_NOT_ALLOWED', message))
    } catch (error) {
      if (error instanceof WorkbenchReadError) throw error
      throw new WorkbenchReadError('PATH_NOT_ALLOWED', `路径越出案卷目录：${errorMessage(error)}`)
    }
  }

  /** Read and validate the case manifest. */
  private async readManifest(caseDir: string, caseId: string): Promise<CaseManifest> {
    const path = this.confine('workbench-case.json', caseDir, '案件清单')
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isMissing(error)) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 缺少 workbench-case.json`)
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单不可读：${errorMessage(error)}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单不是合法 JSON：${path}`)
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单必须是 JSON 对象：${path}`)
    }
    const record = parsed as Record<string, unknown>
    if (record['schemaVersion'] !== 1) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单版本不受支持：${String(record['schemaVersion'])}`)
    }
    if (typeof record['caseId'] !== 'string' || record['caseId'].trim() === '') {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单缺少 caseId')
    }
    if (record['caseId'] !== caseId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `案件清单属于 ${record['caseId']}，与请求案件 ${caseId} 不符`)
    }
    const applicationType = record['applicationType']
    if (applicationType !== 'invention' && applicationType !== 'utility_model') {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单 applicationType 不合法：${String(applicationType)}`)
    }
    const title = typeof record['title'] === 'string' && record['title'].trim() !== '' ? record['title'] : undefined
    const abstractFigureNumber = record['abstractFigureNumber']
    if (abstractFigureNumber !== undefined
      && (typeof abstractFigureNumber !== 'number' || !Number.isInteger(abstractFigureNumber) || abstractFigureNumber <= 0)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单 abstractFigureNumber 必须是正整数')
    }
    return {
      caseId,
      applicationType,
      ...(title === undefined ? {} : { title }),
      ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    }
  }

  /** Discover and validate every current figure pointer in the case. */
  private async readPointers(caseDir: string, caseId: string): Promise<readonly FigureSourceCurrentPointer[]> {
    const dir = this.confine('figure-sources/current', caseDir, '当前版本目录')
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (isMissing(error)) return []
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本目录不可读：${errorMessage(error)}`)
    }
    const pointers: FigureSourceCurrentPointer[] = []
    const seen = new Set<string>()
    for (const name of names.filter(candidate => candidate.endsWith('.json')).sort()) {
      const path = this.confine(`figure-sources/current/${name}`, caseDir, '当前版本指针')
      let pointer: FigureSourceCurrentPointer | undefined
      try {
        pointer = await readCurrentFigurePointerFile(path)
      } catch (error) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针不可读：${errorMessage(error)}`)
      }
      if (pointer === undefined) continue
      if (pointer.caseId !== caseId) {
        throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `当前版本指针 ${name} 属于案件 ${pointer.caseId}，与请求案件 ${caseId} 不符`)
      }
      assertFigureId(pointer.figureId)
      if (!Number.isInteger(pointer.figureNumber) || pointer.figureNumber <= 0) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针 ${name} 的图号不合法`)
      }
      if (basename(path) !== `${pointerStem(pointer.figureNumber, pointer.panelSuffix)}.json`) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针 ${name} 与图身份不一致`)
      }
      if (seen.has(pointer.figureId)) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本目录存在重复图 id：${pointer.figureId}`)
      }
      seen.add(pointer.figureId)
      pointers.push(pointer)
    }
    return pointers.sort((left, right) => {
      if (left.figureNumber !== right.figureNumber) return left.figureNumber - right.figureNumber
      return String(left.figureId).localeCompare(String(right.figureId))
    })
  }

  /** Read, parse, and verify one immutable artifact from the case store. */
  private async readArtifact(caseDir: string, caseId: string, figureId: string, ref: string): Promise<DrawingArtifact> {
    assertArtifactRef(ref)
    let text: string
    try {
      text = (await getArtifact(caseDir, ref)).text
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 不可读：${errorMessage(error)}`)
    }
    let artifact: DrawingArtifact
    try {
      artifact = parseDrawingArtifactJson(text)
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 校验失败：${errorMessage(error)}`)
    }
    if (artifact.caseId !== caseId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于案件 ${artifact.caseId}，与请求案件 ${caseId} 不符`)
    }
    if (artifact.figureId !== figureId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于图 ${artifact.figureId}，与请求图 ${figureId} 不符`)
    }
    if (artifactRef(artifact) !== ref) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品内容摘要与引用 ${ref} 不一致`)
    }
    return artifact
  }

  /** Read optional source text and verify its digest. */
  private async readVerified(
    caseDir: string,
    ref: string,
    expectedSha: string,
    label: string,
    mismatch: 'missing' | 'svg' | 'error',
  ): Promise<VerifiedSource> {
    const path = this.confine(ref, caseDir, label)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isMissing(error)) return { present: false }
      if (error instanceof WorkbenchReadError) throw error
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `${label}不可读：${errorMessage(error)}`)
    }
    if (sha256Hex(text) !== expectedSha) {
      if (mismatch === 'svg') throw new WorkbenchReadError('SVG_HASH_MISMATCH', `${label}摘要与声明不符：${ref}`)
      if (mismatch === 'error') throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `${label}摘要与声明不符：${ref}`)
      return { present: false }
    }
    return { present: true, text, bytes: new TextEncoder().encode(text).length }
  }

  /** Read the artifact's SVG text from its pointer or supporting evidence. */
  private async readSvgText(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<VerifiedSource> {
    const candidates = pointer === undefined
      ? artifact.supportingEvidence
        .filter(source => source.mediaType === 'image/svg+xml')
        .map(source => ({ ref: source.ref, sha256: source.sha256 }))
      : [pointer.sources.svg]
    let firstPresent: VerifiedSource | undefined
    for (const candidate of candidates) {
      const source = await this.readVerified(caseDir, candidate.ref, candidate.sha256, 'SVG 来源', 'svg')
      if (!source.present) continue
      if (candidate.sha256 !== artifact.chain.deliveredSvgSha256 && candidate.sha256 !== artifact.chain.checkedSvgSha256) {
        throw new WorkbenchReadError('SVG_HASH_MISMATCH', `SVG 来源摘要不属于制品 ${artifact.figureId} 的交付链`)
      }
      if (candidate.sha256 === artifact.chain.deliveredSvgSha256) return source
      firstPresent ??= source
    }
    return firstPresent ?? { present: false }
  }

  /** Read the geometry source and validate it against the artifact PDIR. */
  private async readGeometry(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<{ readonly geometry?: PdirGeometry; readonly source: VerifiedSource; readonly sha256: string }> {
    const descriptor = pointer?.sources.geometry ?? artifact.geometryContent
    if (descriptor === undefined) return { source: { present: false }, sha256: '' }
    const source = await this.readVerified(caseDir, descriptor.ref, descriptor.sha256, '几何来源', 'error')
    if (!source.present || source.text === undefined) return { source, sha256: descriptor.sha256 }
    try {
      const geometry = parsePdirGeometryJson(source.text)
      assertGeometryMatchesPdir(geometry, artifact.pdir, artifact.figureId)
      return { geometry, source, sha256: descriptor.sha256 }
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `PDIR-G 校验失败：${errorMessage(error)}`)
    }
  }

  /** Read all snapshot sources and recomputed checks with no approval shortcut. */
  private async readSnapshotSources(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<{ readonly sources: SnapshotSources; readonly checks: WorkbenchFigureChecks }> {
    const inputDescriptor = pointer?.sources.input
      ?? artifact.supportingEvidence.find(source => source.mediaType === 'application/json' && source.ref !== artifact.geometryContent?.ref)
    const input = inputDescriptor === undefined
      ? { present: false }
      : await this.readVerified(caseDir, inputDescriptor.ref, inputDescriptor.sha256, '输入来源', 'missing')
    const inputSha = inputDescriptor?.sha256 ?? ''
    const geometry = await this.readGeometry(caseDir, artifact, pointer)
    const svg = await this.readSvgText(caseDir, artifact, pointer)
    const specDescriptor = pointer?.sources.specification
      ?? artifact.pdir.document.sources.find(source => source.ref.startsWith('figure-sources/specification.'))
    const specification = specDescriptor === undefined
      ? { present: false }
      : await this.readVerified(caseDir, specDescriptor.ref, specDescriptor.sha256, '说明书来源', 'missing')
    const specSha = specDescriptor?.sha256 ?? ''
    let checks: WorkbenchFigureChecks
    try {
      const computed = await buildPdirFigureChecks({
        caseDir,
        artifact,
        ...(svg.text === undefined ? {} : { svgText: svg.text }),
      })
      checks = {
        renderCheck: computed.renderCheck,
        annotationCheck: computed.annotationCheck,
        analysisComparison: computed.analysisComparison,
        reproducibilityCheck: computed.reproducibilityCheck,
        evidenceCheck: computed.evidenceCheck,
      }
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `附图检查无法重算：${errorMessage(error)}`)
    }
    const sourceDigests: WorkbenchSourceDigest[] = [
      { role: 'input', mediaType: 'application/json', sha256: inputSha, present: input.present },
      { role: 'geometry', mediaType: 'application/json', sha256: geometry.sha256, present: geometry.source.present },
      { role: 'svg', mediaType: 'image/svg+xml', sha256: artifact.chain.deliveredSvgSha256, present: svg.present },
      { role: 'specification', mediaType: 'text/plain', sha256: specSha, present: specification.present },
    ]
    return {
      sources: {
        ...(geometry.geometry === undefined ? {} : { geometry: geometry.geometry }),
        ...(svg.text === undefined ? {} : { svgText: svg.text }),
        ...(svg.bytes === undefined ? {} : { svgBytes: svg.bytes }),
        ...(specification.text === undefined ? {} : { specificationText: specification.text }),
        sourceDigests,
      },
      checks,
    }
  }

  /** Build one complete snapshot from an artifact and its sources. */
  private async buildSnapshot(input: {
    readonly caseId: string
    readonly caseDir: string
    readonly manifest: CaseManifest
    readonly artifact: DrawingArtifact
    readonly pointer?: FigureSourceCurrentPointer
    readonly figureNumbers: readonly number[]
  }): Promise<FigureCaseSnapshot> {
    const { caseId, caseDir, manifest, artifact, pointer } = input
    const { sources, checks } = await this.readSnapshotSources(caseDir, artifact, pointer)
    const panelSuffix = pointer?.panelSuffix ?? derivePanelSuffix(artifact.figureId, artifact.figureNumber)
    const issues = buildFigureIssues({
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      figureNumbers: input.figureNumbers,
      semantic: artifact.pdir,
      ...(sources.geometry === undefined ? {} : { geometry: sources.geometry }),
      checks: {
        renderCheck: checks.renderCheck,
        annotationCheck: checks.annotationCheck,
        analysisComparison: checks.analysisComparison,
        reproducibilityCheck: checks.reproducibilityCheck,
        evidenceCheck: checks.evidenceCheck,
      },
      ruleVersion: artifact.digests.ruleVersion,
      ...(sources.specificationText === undefined ? {} : { specificationText: sources.specificationText }),
    })
    return {
      version: WORKBENCH_DTO_V1,
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      ...(panelSuffix === undefined ? {} : { panelSuffix }),
      artifactRef: pointer?.artifactRef ?? artifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      evidenceGrade: 'pdir',
      abstractFigure: manifest.abstractFigureNumber === artifact.figureNumber && panelSuffix === undefined,
      pdir: {
        semantic: artifact.pdir,
        ...(sources.geometry === undefined ? {} : { geometry: sources.geometry }),
        semanticDigest: artifact.digests.caseSemanticDigest,
        sourceDigest: artifact.digests.caseSourceDigest,
        figureSourceDigest: artifact.digests.figureSourceDigest,
      },
      svgSha256: artifact.chain.deliveredSvgSha256,
      checkedSvgSha256: artifact.chain.checkedSvgSha256,
      media: {
        kind: 'svg',
        mediaType: 'image/svg+xml',
        sha256: artifact.chain.deliveredSvgSha256,
        ...(sources.svgBytes === undefined ? {} : { bytes: sources.svgBytes }),
      },
      checks,
      issues,
      sourceDigests: sources.sourceDigests,
      capabilities: CAPABILITIES,
    }
  }

  /** Build one SVG media payload for an artifact. */
  private async mediaPayload(
    caseId: string,
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<WorkbenchFigureMediaPayload> {
    const svg = await this.readSvgText(caseDir, artifact, pointer)
    if (!svg.present || svg.text === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${artifact.figureId} 缺少可读的交付 SVG`)
    }
    if (sha256Hex(svg.text) !== artifact.chain.deliveredSvgSha256) {
      throw new WorkbenchReadError('SVG_HASH_MISMATCH', `图 ${artifact.figureId} 的 SVG 与交付链摘要不符`)
    }
    return {
      version: WORKBENCH_DTO_V1,
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      artifactRef: pointer?.artifactRef ?? artifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      svgSha256: artifact.chain.deliveredSvgSha256,
      mediaType: 'image/svg+xml',
      svgText: svg.text,
      bytes: svg.bytes ?? new TextEncoder().encode(svg.text).length,
    }
  }
}

/** Derive a panel suffix from the stable figure id when no pointer is present. */
function derivePanelSuffix(figureId: FigureId, figureNumber: number): string | undefined {
  const prefix = `fig-${String(figureNumber)}`
  const raw = String(figureId)
  if (raw === prefix) return undefined
  if (!raw.startsWith(prefix)) return undefined
  const suffix = raw.slice(prefix.length)
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(suffix) ? suffix : undefined
}
