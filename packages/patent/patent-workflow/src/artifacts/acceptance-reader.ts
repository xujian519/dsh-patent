/**
 * 验收文件与附图的只读两级引用读取。
 *
 * 读取顺序固定为“验收 ref → 记录 → artifactRef → artifact”：每级都重算内容摘要，
 * 再重算 artifact 的 `artifactRef` 与 `artifactDigest`，最后核对 artifact 内引用的
 * `inputContent`／`geometryContent`／`supportingEvidence`。任一级不一致即拒绝，不返回
 * 部分结果。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/acceptance-reader
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  artifactRef,
  FigureAcceptanceRecordError,
  FigureArtifactError,
  FigureCapabilityError,
  LegacyArtifactError,
  parseDrawingArtifactJson,
  parseFigureAcceptanceJson,
  parseLegacyArtifactJson,
  readDrawingArtifactVersion,
} from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type {
  AcceptanceArtifactReader,
  AcceptanceArtifactRequest,
  AcceptanceArtifactResult,
  FigureAcceptanceFile,
  FigureAcceptanceRecord,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { ArtifactError, getArtifact } from './store.ts'
import type { ScopedArtifactStore } from './store.ts'

/** 内容寻址的验收与 artifact 引用。 */
const STORE_REF_PATTERN = /^(drawing_artifact|figure_acceptance)@[0-9a-f]{64}$/

/** Read one source referenced by a managed acceptance record. */
export type AcceptanceSourceReader = (
  source: SourceContentRef,
) => Promise<string | Uint8Array | undefined>

/**
 * 按内容寻址引用读取并校验验收文件，不预先选定任何图记录。
 * @param caseDir - 案件根目录；验收文件位于其制品库中。
 * @param acceptanceRef - `figure_acceptance@<完整 64 位 sha256>`。
 * @returns 已校验的验收文件。
 * @throws FigureCapabilityError 引用缺失、摘要不符、版本未发布或文件形状非法时。
 */
export async function readFigureAcceptanceFile(
  caseDir: string,
  acceptanceRef: string,
): Promise<FigureAcceptanceFile> {
  const acceptanceText = await readStoreText(caseDir, acceptanceRef, 'acceptance')
  return parseAcceptance(acceptanceText, acceptanceRef)
}

/**
 * Read and verify one acceptance file through a bound managed artifact port.
 * @param artifacts - Artifact port bound to one case operation.
 * @param acceptanceRef - Content-addressed `figure_acceptance@` reference.
 * @returns The verified acceptance file.
 */
export async function readFigureAcceptanceFileFromStore(
  artifacts: ScopedArtifactStore,
  acceptanceRef: string,
): Promise<FigureAcceptanceFile> {
  const acceptanceText = await readStoreTextFrom(artifacts, acceptanceRef, 'acceptance')
  return parseAcceptance(acceptanceText, acceptanceRef)
}

/**
 * 创建只读两级引用读取器；不持有可变状态。
 * @returns 可供 `patent-filing` 注入的 `AcceptanceArtifactReader`。
 */
export function createAcceptanceArtifactReader(): AcceptanceArtifactReader {
  return {
    async read(request: AcceptanceArtifactRequest): Promise<AcceptanceArtifactResult> {
      return readAcceptanceResult({
        acceptanceRef: request.acceptanceRef,
        figureNumber: request.figureNumber,
        readAcceptance: ref => readFigureAcceptanceFile(request.caseDir, ref),
        readArtifact: ref => readStoreText(request.caseDir, ref, 'artifact'),
        verifySources: artifact => verifyArtifactSources(request.caseDir, artifact),
      })
    },
  }
}

/**
 * Create a two-level acceptance reader bound to one managed artifact port.
 * @param artifacts - Artifact port bound to one case operation.
 * @param readSource - Optional reader for non-artifact sources stored outside the artifact port.
 * @returns A reader that verifies exact acceptance, artifact, and source bytes.
 */
export function createScopedAcceptanceArtifactReader(
  artifacts: ScopedArtifactStore,
  readSource?: AcceptanceSourceReader,
): AcceptanceArtifactReader {
  return {
    read(request: AcceptanceArtifactRequest): Promise<AcceptanceArtifactResult> {
      return readAcceptanceResult({
        acceptanceRef: request.acceptanceRef,
        figureNumber: request.figureNumber,
        readAcceptance: ref => readFigureAcceptanceFileFromStore(artifacts, ref),
        readArtifact: ref => readStoreTextFrom(artifacts, ref, 'artifact'),
        verifySources: artifact => verifyArtifactSourcesFrom(artifacts, artifact, readSource),
      })
    },
  }
}

async function readAcceptanceResult(input: {
  readonly acceptanceRef: string
  readonly figureNumber: number | undefined
  readonly readAcceptance: (ref: string) => Promise<FigureAcceptanceFile>
  readonly readArtifact: (ref: string) => Promise<string>
  readonly verifySources: (artifact: VersionedDrawingArtifact) => Promise<void>
}): Promise<AcceptanceArtifactResult> {
  const acceptance = await input.readAcceptance(input.acceptanceRef)
  const selected = selectRecord(acceptance, input.figureNumber)
  const artifactText = await input.readArtifact(selected.record.artifactRef)
  const artifact = parseArtifact(artifactText, selected.record.artifactRef)
  if (artifactRef(artifact) !== selected.record.artifactRef) {
    throw new FigureCapabilityError(
      'reference-mismatch',
      `artifact 的完整摘要与记录 ${selected.record.artifactRef} 不符`,
    )
  }
  if (artifact.caseId !== acceptance.case.caseId) {
    throw new FigureCapabilityError(
      'case-mismatch',
      `artifact 的 caseId ${artifact.caseId} 与验收文件 ${acceptance.case.caseId} 不一致`,
    )
  }
  if (artifact.figureNumber !== selected.figureNumber) {
    throw new FigureCapabilityError(
      'reference-mismatch',
      `artifact 的图号 ${String(artifact.figureNumber)} 与验收记录 ${String(selected.figureNumber)} 不一致`,
    )
  }
  if (artifact.digests.artifactDigest !== selected.record.artifactDigest) {
    throw new FigureCapabilityError(
      'digest-mismatch',
      'artifact 的 artifactDigest 与验收记录不符',
    )
  }
  await input.verifySources(artifact)
  return {
    acceptanceRef: input.acceptanceRef,
    acceptance,
    record: selected.record,
    artifactRef: selected.record.artifactRef,
    artifact,
  }
}

/**
 * 按案件制品库读取正文，并把存储错误归入能力错误。
 * @param caseDir - 案件根目录。
 * @param ref - 内容寻址引用。
 * @param kind - 读取对象，用于错误码与消息。
 * @returns 正文。
 */
async function readStoreText(caseDir: string, ref: string, kind: 'acceptance' | 'artifact'): Promise<string> {
  try {
    return (await getArtifact(caseDir, ref)).text
  } catch (error) {
    throw storeReadFailure(error, ref, kind)
  }
}

async function readStoreTextFrom(
  artifacts: ScopedArtifactStore,
  ref: string,
  kind: 'acceptance' | 'artifact',
): Promise<string> {
  try {
    return (await artifacts.getArtifact(ref)).text
  } catch (error) {
    throw storeReadFailure(error, ref, kind)
  }
}

function storeReadFailure(error: unknown, ref: string, kind: 'acceptance' | 'artifact'): unknown {
  if (!(error instanceof ArtifactError)) return error
  if (error.code === 'missing-artifact') {
    return new FigureCapabilityError(
      kind === 'acceptance' ? 'acceptance-unreadable' : 'artifact-unreadable',
      `${kind} ${ref} 不存在：${error.message}`,
    )
  }
  if (error.code === 'digest-mismatch') {
    return new FigureCapabilityError('content-mismatch', `${kind} ${ref} 的内容摘要与引用不符：${error.message}`)
  }
  return new FigureCapabilityError('reference-mismatch', `${kind} ${ref} 的引用无效：${error.message}`)
}

/**
 * 解析验收文件并转换错误码。
 * @param text - 验收文件正文。
 * @param ref - 面向消息的引用。
 * @returns 已校验的验收文件。
 */
function parseAcceptance(text: string, ref: string): FigureAcceptanceFile {
  try {
    return parseFigureAcceptanceJson(text)
  } catch (error) {
    /* v8 ignore next 4 -- parseFigureAcceptanceJson 只抛 FigureAcceptanceRecordError；else 分支是运行时缺陷。 */
    if (error instanceof FigureAcceptanceRecordError) {
      const code = error.code === 'unknown-version' ? 'acceptance-version-unsupported' : 'content-mismatch'
      throw new FigureCapabilityError(code, `验收文件 ${ref} 不可用：${error.message}`)
    }
    /* v8 ignore next -- parseFigureAcceptanceJson 只抛 FigureAcceptanceRecordError；其余异常是运行时缺陷。 */
    throw error
  }
}

/**
 * 解析 artifact；按版本分派 v1 legacy 与 v2 PDIR。
 * @param text - artifact 正文。
 * @param ref - 面向消息的引用。
 * @returns 已校验的版本化 artifact。
 */
function parseArtifact(text: string, ref: string): VersionedDrawingArtifact {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureCapabilityError('artifact-unreadable', `artifact ${ref} 不是合法 JSON`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new FigureCapabilityError('artifact-unreadable', `artifact ${ref} 必须是 JSON 对象`)
  }
  let version: 1 | 2
  try {
    version = readDrawingArtifactVersion(parsed)
  } catch {
    throw new FigureCapabilityError('artifact-version-unsupported', `artifact ${ref} 的版本未发布`)
  }
  try {
    return version === 2 ? parseDrawingArtifactJson(text) : parseLegacyArtifactJson(text)
  } catch (error) {
    if (error instanceof FigureArtifactError) {
      throw new FigureCapabilityError('content-mismatch', `artifact ${ref} 校验失败：${error.message}`)
    }
    /* v8 ignore next 3 -- parseLegacyArtifactJson 只抛 LegacyArtifactError；else 分支是运行时缺陷。 */
    if (error instanceof LegacyArtifactError) {
      throw new FigureCapabilityError('content-mismatch', `artifact ${ref} 校验失败：${error.message}`)
    }
    /* v8 ignore next -- 两个解析器只抛各自的 artifact 错误；其余异常是运行时缺陷。 */
    throw error
  }
}

/**
 * 从验收文件选定唯一记录。
 * @param file - 验收文件。
 * @param figureNumber - 调用方指定的图号；单图文件可省略。
 * @returns 记录与图号。
 */
function selectRecord(
  file: FigureAcceptanceFile,
  figureNumber: number | undefined,
): { readonly record: FigureAcceptanceRecord; readonly figureNumber: number } {
  if (figureNumber !== undefined) {
    const summary = file.case.figures.find(entry => entry.figureNumber === figureNumber)
    if (summary === undefined) {
      throw new FigureCapabilityError('reference-mismatch', `验收文件没有图 ${String(figureNumber)} 的记录`)
    }
    const record = file.figures.find(entry => entry.recordDigest === summary.recordDigest)
    if (record === undefined) {
      throw new FigureCapabilityError(
        'reference-mismatch',
        `图 ${String(figureNumber)} 的 recordDigest 在验收记录中找不到对应项`,
      )
    }
    return { record, figureNumber }
  }
  if (file.figures.length !== 1) {
    throw new FigureCapabilityError(
      'invalid-input',
      `验收文件含 ${String(file.figures.length)} 张图；必须给出 figureNumber 才能选定唯一记录`,
    )
  }
  const record = file.figures[0]
  /* v8 ignore next 3 -- 上面的 length === 1 已保证首项存在。 */
  if (record === undefined) {
    throw new FigureCapabilityError('invalid-input', '验收文件没有图记录')
  }
  const summary = file.case.figures.find(entry => entry.recordDigest === record.recordDigest)
  if (summary === undefined) {
    throw new FigureCapabilityError('reference-mismatch', '验收记录未在案件汇总中登记')
  }
  return { record, figureNumber: summary.figureNumber }
}

/**
 * 重算 artifact 内全部可读来源的内容摘要。
 * @param caseDir - 案件根目录。
 * @param artifact - 已校验的 artifact。
 * @throws FigureCapabilityError 任一来源不可读或摘要不符。
 */
async function verifyArtifactSources(caseDir: string, artifact: VersionedDrawingArtifact): Promise<void> {
  for (const source of artifactSources(artifact)) {
    await verifySource(caseDir, source.ref, source.label)
  }
}

async function verifyArtifactSourcesFrom(
  artifacts: ScopedArtifactStore,
  artifact: VersionedDrawingArtifact,
  readSource?: AcceptanceSourceReader,
): Promise<void> {
  for (const source of artifactSources(artifact)) {
    const bytes = STORE_REF_PATTERN.test(source.ref.ref)
      ? Buffer.from(await readStoreTextFrom(artifacts, source.ref.ref, 'artifact'), 'utf8')
      : await readManagedSource(readSource, source.ref, source.label)
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== source.ref.sha256) {
      throw new FigureCapabilityError(
        'content-mismatch',
        `${source.label} 的内容摘要 ${actual} 与声明 ${source.ref.sha256} 不符`,
      )
    }
  }
}

function artifactSources(artifact: VersionedDrawingArtifact): readonly {
  readonly label: string
  readonly ref: SourceContentRef
}[] {
  const sources: { readonly label: string; readonly ref: SourceContentRef }[] = []
  if (artifact.version === 1) {
    sources.push({ label: 'inputContent', ref: artifact.inputContent })
  } else if (artifact.geometryContent !== undefined) {
    sources.push({ label: 'geometryContent', ref: artifact.geometryContent })
  }
  artifact.supportingEvidence.forEach((ref, index) => {
    sources.push({ label: `supportingEvidence[${String(index)}]`, ref })
  })
  return sources
}

async function readManagedSource(
  readSource: AcceptanceSourceReader | undefined,
  source: SourceContentRef,
  label: string,
): Promise<Buffer> {
  const content = readSource === undefined ? undefined : await readSource(source)
  if (content === undefined) {
    throw new FigureCapabilityError(
      'artifact-unreadable',
      `${label} 的来源 ${source.ref} 在受管案件中不可读`,
    )
  }
  return typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content)
}

/**
 * 读取一条来源内容并重算完整 SHA-256。
 * @param caseDir - 案件根目录。
 * @param source - 来源引用。
 * @param label - 面向消息的字段名。
 * @throws FigureCapabilityError 内容不可读或摘要不符。
 */
async function verifySource(caseDir: string, source: SourceContentRef, label: string): Promise<void> {
  const bytes = STORE_REF_PATTERN.test(source.ref)
    ? Buffer.from((await readStoreText(caseDir, source.ref, 'artifact')), 'utf8')
    : await readFile(
      resolveConfinedPath(
        source.ref,
        caseDir,
        label,
        message => new FigureCapabilityError('content-mismatch', message),
      ),
    )
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== source.sha256) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `${label} 的内容摘要 ${actual} 与声明 ${source.sha256} 不符`,
    )
  }
}
