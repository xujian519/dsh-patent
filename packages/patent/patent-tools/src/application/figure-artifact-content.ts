/** Verification of imported PDIR v2 artifacts and their exact source bytes. */

import { artifactRef, parseDrawingArtifactJson, sha256Hex, FigureHandoffError } from '@deepseek-ai/dsh-patent-core'
import type { DrawingArtifact } from '@deepseek-ai/dsh-patent-core'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { assertGeometryMatchesPdir, parsePdirGeometryJson } from '../figure/pdir/geometry.ts'
import type { ImportedFigureArtifact } from './figure-artifact-types.ts'

/** Verified text content paired with one imported figure description. */
export interface FigureArtifactContentInput {
  readonly expected: ImportedFigureArtifact
  readonly compatibilityCaseId: string
  readonly artifactText: string
  readonly inputText: string
  readonly geometryText: string
  readonly svgText: string
  readonly specificationText?: string
}

function assertSourceDigest(text: string, expectedSha256: string, label: string): void {
  if (sha256Hex(text) !== expectedSha256) {
    throw new PatentCaseProtocolError('DIGEST_MISMATCH', `${label}摘要与声明不符`)
  }
}

function assertEvidence(
  artifact: DrawingArtifact,
  mediaType: string,
  ref: string,
  sha256: string,
  label: string,
): void {
  const matched = artifact.supportingEvidence.some(source =>
    source.mediaType === mediaType && source.ref === ref && source.sha256 === sha256)
  if (!matched) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `PDIR v2 artifact 缺少匹配的${label}来源 ${ref}`)
  }
}

/**
 * Verify one imported figure's PDIR v2 artifact identity, case compatibility, and exact sources.
 * @param input - Expected descriptor plus exact UTF-8 artifact and source texts.
 */
export function validateImportedFigureContent(input: FigureArtifactContentInput): void {
  const { expected } = input
  if (!/^drawing_artifact@[0-9a-f]{64}$/.test(expected.artifactRef)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图制品引用不合法：${expected.artifactRef}`)
  }
  if (sha256Hex(input.artifactText) !== expected.artifactRef.slice('drawing_artifact@'.length)) {
    throw new PatentCaseProtocolError('DIGEST_MISMATCH', `附图制品文件正文摘要与 ${expected.artifactRef} 不符`)
  }
  let artifact: DrawingArtifact
  try {
    artifact = parseDrawingArtifactJson(input.artifactText)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `仅接受有效 PDIR v2 drawing_artifact：${errorMessage(error)}`, { cause: error })
  }
  if (artifactRef(artifact) !== expected.artifactRef) {
    throw new PatentCaseProtocolError('DIGEST_MISMATCH', `PDIR v2 artifact 引用与正文不符：${expected.artifactRef}`)
  }
  if (artifact.digests.artifactDigest !== expected.artifactDigest) {
    throw new PatentCaseProtocolError('DIGEST_MISMATCH', 'PDIR v2 artifactDigest 与声明不符')
  }
  if (artifact.caseId !== input.compatibilityCaseId) {
    throw new FigureHandoffError(
      'LEGACY_CASE_ID_CONFLICT',
      `PDIR v2 artifact caseId ${artifact.caseId} 与案件兼容身份 ${input.compatibilityCaseId} 不一致`,
    )
  }
  if (artifact.figureId !== expected.figureId || artifact.figureNumber !== expected.figureNumber) {
    throw new PatentCaseProtocolError('RECORD_INVALID', 'PDIR v2 artifact 图身份与导入指针不一致')
  }
  assertSourceDigest(input.inputText, expected.sources.input.sha256, '输入来源')
  assertSourceDigest(input.geometryText, expected.sources.geometry.sha256, '几何来源')
  assertSourceDigest(input.svgText, expected.sources.svg.sha256, 'SVG 来源')
  if (expected.sources.specification !== undefined) {
    if (input.specificationText === undefined) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '缺少已声明的说明书来源正文')
    }
    assertSourceDigest(input.specificationText, expected.sources.specification.sha256, '说明书来源')
  }
  const geometryContent = artifact.geometryContent
  if (geometryContent === undefined
    || geometryContent.ref !== expected.sources.geometry.ref
    || geometryContent.sha256 !== expected.sources.geometry.sha256) {
    throw new PatentCaseProtocolError('RECORD_INVALID', 'PDIR v2 artifact 缺少匹配的 PDIR-G 来源')
  }
  try {
    const geometry = parsePdirGeometryJson(input.geometryText)
    assertGeometryMatchesPdir(geometry, artifact.pdir, artifact.figureId)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `PDIR-G 校验失败：${errorMessage(error)}`, { cause: error })
  }
  assertEvidence(artifact, 'application/json', expected.sources.input.ref, expected.sources.input.sha256, '输入')
  assertEvidence(artifact, 'image/svg+xml', expected.sources.svg.ref, expected.sources.svg.sha256, ' SVG ')
  if (artifact.chain.deliveredSvgSha256 !== expected.sources.svg.sha256) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '交付 SVG 摘要与 PDIR v2 制品交付链不一致')
  }
  try {
    JSON.parse(input.inputText)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '输入来源不是合法 JSON', { cause: error })
  }
}
