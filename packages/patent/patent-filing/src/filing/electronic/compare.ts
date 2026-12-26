/**
 * 官方转换件回读对照：把解析后的四书与已批准草案、图号、正文、权利要求、段落、
 * 公式对象与指定摘要图逐项比较，并把差异定位到文件、节点与行。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/compare
 */

import { errorMessage } from '@deepseek-ai/dsh-value'
import { extname, resolve } from 'node:path'
import { SPEC_PART_HEADINGS, SPEC_PART_ORDER, type SpecPartId } from '@deepseek-ai/dsh-patent-core'
import type {
  ElectronicFilingComparisonInput,
  ElectronicFilingComparisonResult,
  ElectronicFilingIssue,
  ElectronicFigureMapping,
  ElectronicImageContentComparison,
  ElectronicImageReference,
  ElectronicReferenceImage,
} from '../../types.ts'
import { readFileBounded } from '../bounded-read.ts'
import { contentFromDraft } from '../fromDraft.ts'
import { inspectImageBytes, sameImagePixels } from '../image-digest.ts'
import { normalizeText } from './parse-books.ts'
import { parseElectronicPackage } from './package.ts'
import {
  ELECTRONIC_ALLOWED_DIFFERENCES,
  ELECTRONIC_FILING_BOOKS,
  ELECTRONIC_FILING_REQUEST_BOOKS,
  ELECTRONIC_FILING_STANDARD,
  ELECTRONIC_FILING_STANDARD_ID,
} from './standard.ts'

/** 表示证据不足而非确定不一致的问题码。 */
const UNMEASURED_CODES = new Set([
  'image-content-unmeasured',
  'reference-figure-missing',
  'reference-figure-unmeasured',
  'abstract-figure-designation-unmeasured',
])

/** 期望说明书块。 */
type ExpectedBlock =
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[] }

/** 构造问题。 */
function issue(
  code: string,
  message: string,
  file?: string,
  node?: string,
  line?: number,
): ElectronicFilingIssue {
  return {
    code,
    message,
    blocking: true,
    ...(file === undefined ? {} : { file }),
    ...(node === undefined ? {} : { node }),
    ...(line === undefined ? {} : { line }),
  }
}

/** 截断文本，便于阅读差异。 */
function excerpt(text: string): string {
  const chars = Array.from(text)
  return chars.length <= 80 ? text : `${chars.slice(0, 80).join('')}…`
}

/** 由 contentFromDraft 投影出每个五部分章节的期望块。 */
function expectedSections(draft: ElectronicFilingComparisonInput['draft']): Map<SpecPartId, ExpectedBlock[]> {
  const content = contentFromDraft(draft)
  const result = new Map<SpecPartId, ExpectedBlock[]>()
  let current: SpecPartId | undefined
  const byHeading = new Map<string, SpecPartId>(
    SPEC_PART_ORDER.map(part => [SPEC_PART_HEADINGS[part], part]),
  )
  for (const node of content.specification) {
    if (node.kind === 'h3') {
      /* v8 ignore next -- contentFromDraft 的 h3 标题由 SPEC_PART_HEADINGS 生成，text 必然存在 */
      current = byHeading.get(node.text ?? '')
      /* v8 ignore next -- 五部分标题均在 byHeading 中 */
      if (current !== undefined) result.set(current, [])
    } else {
      /* v8 ignore next -- 说明书节点总是跟在已识别的 h3 章节之后 */
      if (current === undefined) continue
      /* v8 ignore next -- h3 节点已初始化该章节的块数组 */
      const blocks = result.get(current) ?? []
      if (node.kind === 'p') {
        /* v8 ignore next -- p 节阶段的 text 来自草案正文、列表项或表题，必然存在 */
        blocks.push({ kind: 'paragraph', text: normalizeText(node.text ?? '') })
      } else {
        /* v8 ignore next -- contentFromDraft 不产生 h4；其余节点为 table，rows 必然存在 */
        blocks.push({ kind: 'table', rows: (node.rows ?? []).map(row => row.map(cell => normalizeText(cell))) })
      }
      result.set(current, blocks)
    }
  }
  return result
}

/** 比较文本并记录问题。 */
function compareText(
  issues: ElectronicFilingIssue[],
  code: string,
  file: string,
  node: string,
  line: number,
  expected: string,
  actual: string,
  label: string,
): void {
  if (normalizeText(expected) === normalizeText(actual)) return
  issues.push(issue(
    code,
    `${label}不一致：期望「${excerpt(normalizeText(expected))}」，实际「${excerpt(normalizeText(actual))}」`,
    file,
    node,
    line,
  ))
}

/** 去掉权利要求 XML 文本中与 num 一致的可选项号前缀。 */
function stripClaimNumberPrefix(text: string, number: number): string {
  return text.replace(new RegExp(`^\\s*${String(number)}\\s*[.、．]\\s*`, 'u'), '')
}

/** 比较权利要求。 */
function compareClaims(
  draft: ElectronicFilingComparisonInput['draft'],
  parsed: Awaited<ReturnType<typeof parseElectronicPackage>>,
  issues: ElectronicFilingIssue[],
): void {
  const file = '100001/100001.xml'
  if (parsed.claims === undefined) {
    issues.push(issue('claims-unreadable', '无法读取 100001 权利要求书', file))
    return
  }
  if (parsed.claims.length !== draft.claims.length) {
    issues.push(issue(
      'claim-count-mismatch',
      `权利要求项数不一致：草案 ${String(draft.claims.length)} 项，XML ${String(parsed.claims.length)} 项`,
      file,
    ))
  }
  for (let index = 0; index < Math.max(parsed.claims.length, draft.claims.length); index += 1) {
    const expected = draft.claims[index]
    const actual = parsed.claims[index]
    if (expected === undefined) {
      /* v8 ignore next -- 循环上界取两者最大值，expected 为空时 actual 必有值 */
      if (actual !== undefined) {
        issues.push(issue('claim-extra', `XML 多出权利要求 ${String(actual.number)}`, file, actual.node, actual.line))
      }
      continue
    }
    if (actual === undefined) {
      issues.push(issue('claim-missing', `XML 缺少第 ${String(index + 1)} 项权利要求`, file))
      continue
    }
    compareText(
      issues,
      'claim-content-mismatch',
      file,
      actual.node,
      actual.line,
      normalizeText(expected),
      normalizeText(stripClaimNumberPrefix(actual.text, actual.number)),
      `权利要求 ${String(index + 1)} 内容`,
    )
    if (actual.inlineObjects > 0) {
      issues.push(issue(
        'claim-inline-object-unverified',
        `权利要求 ${String(index + 1)} 含公式/图片等对象，无法与草案纯文本逐字核对`,
        file,
        actual.node,
        actual.line,
      ))
    }
  }
}

/** 比较说明书章节与块。 */
function compareDescription(
  draft: ElectronicFilingComparisonInput['draft'],
  parsed: Awaited<ReturnType<typeof parseElectronicPackage>>,
  issues: ElectronicFilingIssue[],
): void {
  const file = '100002/100002.xml'
  if (parsed.description === undefined) {
    issues.push(issue('description-unreadable', '无法读取 100002 说明书', file))
    return
  }
  const title = parsed.description.title
  if (title === undefined) {
    issues.push(issue('invention-title-missing', '说明书缺少发明名称', file, 'description', parsed.description.sections[0]?.line))
  } else {
    compareText(issues, 'invention-title-mismatch', file, title.node, title.line, draft.meta.title, title.text, '发明名称')
  }
  const expected = expectedSections(draft)
  const seen = new Set<SpecPartId>()
  const reportedParts = new Set<SpecPartId>()
  const paragraphNums = new Map<string, string>()
  for (const section of parsed.description.sections) {
    seen.add(section.partId)
    const expectedBlocks = expected.get(section.partId) ?? []
    if (!expected.has(section.partId)) {
      issues.push(issue('description-section-unexpected', `XML 出现草案未声明的章节「${SPEC_PART_HEADINGS[section.partId]}」`, file, section.node, section.line))
      continue
    }
    if (section.heading !== undefined) {
      compareText(issues, 'section-heading-mismatch', file, section.node, section.line, SPEC_PART_HEADINGS[section.partId], section.heading, '章节标题')
    }
    for (let index = 0; index < Math.max(section.blocks.length, expectedBlocks.length); index += 1) {
      const expectedBlock = expectedBlocks[index]
      const actualBlock = section.blocks[index]
      if (expectedBlock === undefined) {
        issues.push(issue('description-block-extra', `章节「${SPEC_PART_HEADINGS[section.partId]}」多出内容块`, file, actualBlock?.node, actualBlock?.line))
        continue
      }
      if (actualBlock === undefined) {
        issues.push(issue('description-block-missing', `章节「${SPEC_PART_HEADINGS[section.partId]}」缺第 ${String(index + 1)} 个内容块`, file, section.node, section.line))
        continue
      }
      if (expectedBlock.kind === 'paragraph' && actualBlock.kind === 'paragraph') {
        compareText(issues, 'paragraph-content-mismatch', file, actualBlock.node, actualBlock.line, expectedBlock.text, actualBlock.text, `段落 ${String(index + 1)}`)
        if (actualBlock.num !== undefined) {
          const previous = paragraphNums.get(actualBlock.num)
          if (previous !== undefined) {
            issues.push(issue('paragraph-number-duplicate', `段落号 ${actualBlock.num} 重复（另见 ${previous}）`, file, actualBlock.node, actualBlock.line))
          } else {
            paragraphNums.set(actualBlock.num, actualBlock.node)
          }
        }
        if (actualBlock.inlineObjects > 0) {
          issues.push(issue('paragraph-inline-object-unverified', `段落 ${String(index + 1)} 含公式/图片对象，无法与草案纯文本逐字核对`, file, actualBlock.node, actualBlock.line))
        }
      } else if (expectedBlock.kind === 'table' && actualBlock.kind === 'table') {
        const sameRows = expectedBlock.rows.length === actualBlock.rows.length
          && expectedBlock.rows.every((row, rowIndex) => {
            const actualRow = actualBlock.rows[rowIndex] as readonly string[]
            return row.length === actualRow.length && row.every((cell, cellIndex) => cell === actualRow[cellIndex])
          })
        if (!sameRows) {
          issues.push(issue('table-content-mismatch', `表格 ${String(index + 1)} 内容不一致`, file, actualBlock.node, actualBlock.line))
        }
      } else if (expectedBlock.kind === 'table' && actualBlock.kind === 'table-image') {
        issues.push(issue('table-image-unverified', `表格 ${String(index + 1)} 被转换为图片，无法核对单元格内容`, file, actualBlock.node, actualBlock.line))
      } else {
        issues.push(issue('description-block-kind-mismatch', `内容块类型不一致：草案 ${expectedBlock.kind}，XML ${actualBlock.kind}`, file, actualBlock.node, actualBlock.line))
      }
    }
  }
  for (const partId of SPEC_PART_ORDER) {
    if (!expected.has(partId) && !seen.has(partId)) continue
    if (expected.has(partId) && !seen.has(partId) && !reportedParts.has(partId)) {
      issues.push(issue('description-section-missing', `说明书缺少「${SPEC_PART_HEADINGS[partId]}」章节`, file))
    }
  }
}

/** 比较摘要。 */
function compareAbstract(
  draft: ElectronicFilingComparisonInput['draft'],
  parsed: Awaited<ReturnType<typeof parseElectronicPackage>>,
  issues: ElectronicFilingIssue[],
): void {
  const file = '100004/100004.xml'
  if (parsed.abstract === undefined) {
    issues.push(issue('abstract-unreadable', '无法读取 100004 说明书摘要', file))
    return
  }
  const paragraphs = parsed.abstract.paragraphs
  if (paragraphs.length !== draft.abstract.length) {
    issues.push(issue(
      'abstract-paragraph-count-mismatch',
      `摘要段数不一致：草案 ${String(draft.abstract.length)} 段，XML ${String(paragraphs.length)} 段`,
      file,
    ))
  }
  for (let index = 0; index < Math.max(paragraphs.length, draft.abstract.length); index += 1) {
    const expected = draft.abstract[index]
    const actual = paragraphs[index]
    if (expected === undefined) {
      /* v8 ignore next -- 循环上界取两者最大值，expected 为空时 actual 必有值 */
      if (actual !== undefined) issues.push(issue('abstract-paragraph-extra', `摘要多出第 ${String(index + 1)} 段`, file, actual.node, actual.line))
      continue
    }
    if (actual === undefined) {
      issues.push(issue('abstract-paragraph-missing', `摘要缺少第 ${String(index + 1)} 段`, file))
      continue
    }
    compareText(issues, 'abstract-content-mismatch', file, actual.node, actual.line, expected, actual.text, `摘要第 ${String(index + 1)} 段`)
  }
}

/** 比较摘要附图指定。 */
function compareAbstractFigure(
  draft: ElectronicFilingComparisonInput['draft'],
  parsed: Awaited<ReturnType<typeof parseElectronicPackage>>,
  issues: ElectronicFilingIssue[],
): ElectronicFilingComparisonResult['abstractFigure'] {
  let expected: number | undefined
  if (draft.abstractFigure !== undefined) expected = Number(draft.abstractFigure)
  else if (draft.figureFiles.length > 0) expected = 1
  const designations = parsed.requests.flatMap(request => request.abstractFigureNumber === undefined
    ? []
    : [{
      number: request.abstractFigureNumber,
      file: request.file,
      node: request.node,
      line: request.line,
    }])
  if (designations.length === 0) {
    if (expected === undefined) return { status: 'matched' }
    const request = parsed.requests[0]
    if (request !== undefined) {
      issues.push(issue(
        'abstract-figure-designation-missing',
        `请求书 ${request.file} 存在但缺少摘要附图指定（摘要附图/图号），无法核对摘要图号 ${String(expected)}`,
        request.file,
        request.node,
        request.line,
      ))
      return { expected, status: 'mismatch' }
    }
    issues.push(issue(
      'abstract-figure-designation-unmeasured',
      `案卷包未包含请求书摘要附图指定（${ELECTRONIC_FILING_REQUEST_BOOKS.join('/')}），无法核对摘要图号 ${String(expected)}`,
    ))
    return { expected, status: 'not_assessed' }
  }
  const first = designations[0]
  /* v8 ignore next -- designations 非空才会走到这里；显式判空保留类型收窄。 */
  if (first === undefined) return { status: 'not_assessed' }
  const designated = first.number
  const unique = new Set(designations.map(designation => designation.number))
  if (unique.size > 1) {
    issues.push(issue('abstract-figure-designation-conflict', `请求书摘要附图指定相互冲突：${[...unique].join('、')}`, first.file, first.node, first.line))
    return {
      ...(expected === undefined ? {} : { expected }),
      designated,
      sourceFile: first.file,
      node: first.node,
      status: 'mismatch',
    }
  }
  if (expected === undefined) {
    issues.push(issue('abstract-figure-unexpected', `无附图草案不应指定摘要附图，实际指定图${String(designated)}`, first.file, first.node, first.line))
    return {
      designated,
      sourceFile: first.file,
      node: first.node,
      status: 'mismatch',
    }
  }
  if (designated !== expected) {
    issues.push(issue('abstract-figure-mismatch', `摘要附图应为图${String(expected)}，请求书指定为图${String(designated)}`, first.file, first.node, first.line))
    return {
      expected,
      designated,
      sourceFile: first.file,
      node: first.node,
      status: 'mismatch',
    }
  }
  return {
    expected,
    designated,
    sourceFile: first.file,
    node: first.node,
    status: 'matched',
  }
}

/** 解析参考图字节：显式 referenceImages 优先，其次草案位图路径。 */
async function referenceForFigure(
  input: ElectronicFilingComparisonInput,
  figureNumber: number,
  draftPath: string,
  signal?: AbortSignal,
): Promise<{ reference: ElectronicReferenceImage & { bytes: Uint8Array }; source: string } | undefined> {
  const explicit = input.referenceImages?.find(item => item.figureNumber === figureNumber)
  const base = input.cwd ?? process.cwd()
  if (explicit !== undefined) {
    if (explicit.bytes !== undefined) {
      return { reference: { ...explicit, bytes: explicit.bytes }, source: explicit.source ?? explicit.path ?? `reference:${String(figureNumber)}` }
    }
    if (explicit.path !== undefined) {
      try {
        const bytes = new Uint8Array(await readFileBounded(
          resolve(base, explicit.path),
          ELECTRONIC_FILING_STANDARD.images.maxBytes,
          signal,
        ))
        return { reference: { ...explicit, bytes }, source: explicit.source ?? explicit.path }
      } catch {
        signal?.throwIfAborted()
        return undefined
      }
    }
  }
  if (extname(draftPath).toLowerCase() === '.svg') return undefined
  try {
    const bytes = new Uint8Array(await readFileBounded(
      resolve(base, draftPath),
      ELECTRONIC_FILING_STANDARD.images.maxBytes,
      signal,
    ))
    return { reference: { figureNumber, bytes, source: draftPath }, source: draftPath }
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

/** 比较一张官方图片与参考图内容。 */
async function compareFigureImage(
  input: ElectronicFilingComparisonInput,
  figureNumber: number,
  draftPath: string,
  official: ElectronicImageReference,
  officialBytes: Uint8Array | undefined,
  issues: ElectronicFilingIssue[],
  mapping: ElectronicFigureMapping,
  signal?: AbortSignal,
): Promise<void> {
  if (officialBytes === undefined || official.sha256 === undefined || official.image === undefined) {
    mapping.contentStatus = 'missing'
    return
  }
  const reference = await referenceForFigure(input, figureNumber, draftPath, signal)
  if (reference === undefined) {
    mapping.contentStatus = 'unmeasured'
    mapping.contentReason = 'reference-figure-missing'
    issues.push(issue('reference-figure-missing', `图${String(figureNumber)} 缺少可比对的参考图（草案源图或成品内嵌图）`, '100003/100003.xml', official.node, official.line))
    return
  }
  mapping.sourceFigure = draftPath
  const referenceIdentity = inspectImageBytes(reference.reference.bytes)
  if (reference.reference.bytes.byteLength === officialBytes.byteLength
    && Buffer.compare(Buffer.from(reference.reference.bytes), Buffer.from(officialBytes)) === 0) {
    mapping.contentStatus = 'same'
    return
  }
  if (referenceIdentity.pixelSha256 !== undefined && official.image.pixelSha256 !== undefined) {
    if (sameImagePixels(referenceIdentity, official.image)) {
      mapping.contentStatus = 'same'
      return
    }
    mapping.contentStatus = 'different'
    mapping.contentReason = 'pixel-digest-mismatch'
    issues.push(issue('image-content-mismatch', `图${String(figureNumber)} 像素内容与参考图不一致`, '100003/100003.xml', official.node, official.line))
    return
  }
  if (input.imageComparator !== undefined) {
    let comparison: ElectronicImageContentComparison
    try {
      comparison = await input.imageComparator({
        reference: reference.reference,
        candidate: { ...official, bytes: officialBytes },
      })
    } catch (error) {
      comparison = { status: 'unmeasured', reason: errorMessage(error) }
    }
    mapping.contentStatus = comparison.status
    if (comparison.reason !== undefined) mapping.contentReason = comparison.reason
    if (comparison.status === 'different') {
      issues.push(issue('image-content-mismatch', `图${String(figureNumber)} 内容与参考图不一致：${comparison.reason}`, '100003/100003.xml', official.node, official.line))
    } else if (comparison.status === 'unmeasured') {
      issues.push(issue('image-content-unmeasured', `图${String(figureNumber)} 内容比较未测：${comparison.reason}`, '100003/100003.xml', official.node, official.line))
    }
    return
  }
  if (referenceIdentity.widthPx !== undefined && official.image.widthPx !== undefined
    && referenceIdentity.heightPx !== undefined && official.image.heightPx !== undefined
    && (referenceIdentity.widthPx !== official.image.widthPx || referenceIdentity.heightPx !== official.image.heightPx)) {
    mapping.contentStatus = 'different'
    mapping.contentReason = 'image-dimensions-mismatch'
    issues.push(issue(
      'image-content-mismatch',
      `图${String(figureNumber)} 像素尺寸不一致：参考 ${String(referenceIdentity.widthPx)}×${String(referenceIdentity.heightPx)}，官方 ${String(official.image.widthPx)}×${String(official.image.heightPx)}`,
      '100003/100003.xml',
      official.node,
      official.line,
    ))
    return
  }
  mapping.contentStatus = 'unmeasured'
  mapping.contentReason = 'image-content-comparison-unavailable'
  issues.push(issue(
    'image-content-unmeasured',
    `图${String(figureNumber)} 为 ${official.declaredFormat} 重编码且没有可用内容比较器，不能按相同处理`,
    '100003/100003.xml',
    official.node,
    official.line,
  ))
}

/** 比较说明书附图与逐图图片。 */
async function compareDrawings(
  input: ElectronicFilingComparisonInput,
  parsed: Awaited<ReturnType<typeof parseElectronicPackage>>,
  issues: ElectronicFilingIssue[],
  signal?: AbortSignal,
): Promise<ElectronicFigureMapping[]> {
  const draftFigures = input.draft.figureFiles
  const drawings = parsed.drawings
  if (draftFigures.length > 0 && drawings === undefined) {
    issues.push(issue('figures-book-missing', '草案含附图但案卷包缺少 100003 说明书附图', '100003/100003.xml'))
  }
  if (draftFigures.length === 0 && drawings !== undefined && drawings.length > 0) {
    issues.push(issue('unexpected-figures', `草案无附图但 100003 含 ${String(drawings.length)} 幅图`, '100003/100003.xml'))
  }
  const mappings: ElectronicFigureMapping[] = []
  const max = Math.max(drawings?.length ?? 0, draftFigures.length)
  for (let index = 0; index < max; index += 1) {
    const figureNumber = index + 1
    const parsedFigure = drawings?.[index]
    const draftPath = draftFigures[index]
    const mapping: ElectronicFigureMapping = {
      figureNumber,
      ...(draftPath === undefined ? {} : { sourceFigure: draftPath }),
      contentStatus: 'missing',
    }
    if (parsedFigure === undefined) {
      /* v8 ignore next -- 循环上界取两者最大值，parsedFigure 为空时 draftPath 必有值 */
      if (draftPath !== undefined) {
        issues.push(issue('figure-missing', `案卷包缺少图${String(figureNumber)}`, '100003/100003.xml'))
      }
      mappings.push(mapping)
      continue
    }
    if (draftPath === undefined) {
      issues.push(issue('figure-extra', `案卷包多出图${String(parsedFigure.number)}`, '100003/100003.xml', parsedFigure.node, parsedFigure.line))
    }
    const expectedLabel = `图${String(figureNumber)}`
    const label = parsedFigure.labels?.replace(/\s+/gu, '') ?? ''
    if (label !== expectedLabel && label !== String(figureNumber)) {
      issues.push(issue('figure-label-mismatch', `图${String(figureNumber)} 的 figure-labels 应为「${expectedLabel}」，实际「${parsedFigure.labels ?? ''}」`, '100003/100003.xml', parsedFigure.node, parsedFigure.line))
    }
    const image = parsedFigure.image
    if (image === undefined) {
      mapping.contentStatus = 'missing'
      mappings.push(mapping)
      continue
    }
    mapping.officialFile = image.entryPath
    mapping.officialFormat = image.declaredFormat
    if (image.widthMm !== undefined) mapping.officialWidthMm = image.widthMm
    if (image.heightMm !== undefined) mapping.officialHeightMm = image.heightMm
    if (image.sha256 !== undefined) mapping.officialSha256 = image.sha256
    if (draftPath !== undefined && parsedFigure.number === figureNumber) {
      const bytes = parsed.entries.get(image.entryPath)
      await compareFigureImage(input, figureNumber, draftPath, image, bytes, issues, mapping, signal)
      const identity = image.image
      if (
        identity?.widthPx !== undefined && identity.heightPx !== undefined
        && image.widthMm !== undefined && image.heightMm !== undefined
      ) {
        const pixelAspect = identity.widthPx / identity.heightPx
        const declaredAspect = image.widthMm / image.heightMm
        if (Math.abs(pixelAspect - declaredAspect) / Math.max(pixelAspect, declaredAspect) > 0.05) {
          issues.push(issue(
            'figure-aspect-mismatch',
            `图${String(figureNumber)} 声明尺寸 ${String(image.widthMm)}×${String(image.heightMm)} mm 与像素比例不一致`,
            '100003/100003.xml',
            image.node,
            image.line,
          ))
        }
      }
    } else if (draftPath === undefined) {
      mapping.contentStatus = 'unmeasured'
      mapping.contentReason = 'unexpected-figure'
    }
    mappings.push(mapping)
  }
  return mappings
}

/**
 * 回读官方转换案卷包并与已批准草案对照。
 * @param input - 草案、案卷包、参考图与可选图片比较器。
 * @param signal - 可选的取消信号。
 * @returns 三态结果、逐图映射与节点级问题。
 */
export async function verifyElectronicFilingPackage(
  input: ElectronicFilingComparisonInput,
  signal?: AbortSignal,
): Promise<ElectronicFilingComparisonResult> {
  const parsed = await parseElectronicPackage(input.packagePath, signal)
  const issues = [...parsed.issues]
  compareClaims(input.draft, parsed, issues)
  compareDescription(input.draft, parsed, issues)
  compareAbstract(input.draft, parsed, issues)
  const abstractFigure = compareAbstractFigure(input.draft, parsed, issues)
  const figures = await compareDrawings(input, parsed, issues, signal)
  const blockingIssues = issues.filter(item => item.blocking)
  const definite = blockingIssues.filter(item => !UNMEASURED_CODES.has(item.code))
  const unmeasured = issues.some(item => UNMEASURED_CODES.has(item.code))
    || figures.some(figure => figure.contentStatus === 'unmeasured')
    || abstractFigure.status === 'not_assessed'
  let status: ElectronicFilingComparisonResult['status']
  if (definite.length > 0) status = 'failed'
  else if (blockingIssues.length > 0 || unmeasured) status = 'not_assessed'
  else status = 'passed'
  const bookCodes = [
    ...ELECTRONIC_FILING_BOOKS.map(book => book.code),
    ...ELECTRONIC_FILING_REQUEST_BOOKS.filter(code => parsed.books.has(code)),
  ]
  return {
    status,
    standardId: ELECTRONIC_FILING_STANDARD_ID,
    ...(parsed.standardVersion === undefined ? {} : { standardVersion: parsed.standardVersion }),
    packageDigest: parsed.packageDigest,
    books: bookCodes.map((code) => {
      const file = parsed.books.get(code)
      return { code, ...(file === undefined ? {} : { file }), present: file !== undefined }
    }),
    figures,
    abstractFigure,
    allowedDifferences: ELECTRONIC_ALLOWED_DIFFERENCES,
    issues,
  }
}
