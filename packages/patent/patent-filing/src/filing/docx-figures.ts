/**
 * DOCX 正文附图结构：解析 `word/_rels/document.xml.rels` 的关系与
 * `word/document.xml` 的绘制顺序、关系引用、显示尺寸和裁切，再按落版期望核对。
 *
 * 字节摘要只能证明媒体条目没变；这里把每个正文绘制对象按顺序解析到实际嵌入
 * 媒体和像素身份，核对图序、摘要指定、替换、重图、缺图、尺寸漂移和页内裁切。
 * @module @deepseek-ai/dsh-patent-filing/filing/docx-figures
 */

import { posix } from 'node:path'
import type {
  DocumentFigureExpectations,
  FigureImageIdentity,
} from '../types.ts'
import { inspectImageBytes, sameImagePixels } from './image-digest.ts'

/** 文档关系表中的一项。 */
export type DocxRelationship = {
  /** 关系 ID，如 `rId9`。 */
  readonly id: string
  /** 关系类型 URI。 */
  readonly type: string
  /** 原始 Target。 */
  readonly target: string
  /** 是否外部目标（`TargetMode="External"`）。 */
  readonly external: boolean
}

/** 正文中的一个绘制对象及其解析结果。 */
export type DocxDrawing = {
  /** 正文图片顺序（0 起）。 */
  readonly order: number
  /** 0 起段落序号。 */
  readonly paragraphIndex: number
  /** 所在节序号（0 起）。 */
  readonly sectionIndex: number
  /** 图片关系 ID；缺失时 undefined。 */
  readonly relationshipId?: string
  /** 解析到的 `word/media/...` 条目名；无法解析时 undefined。 */
  readonly mediaName?: string
  /** 解压后媒体字节的 SHA-256；无法解析时 undefined。 */
  readonly mediaSha256?: string
  /** 实际嵌入图片的内容身份；无法解析时 undefined。 */
  readonly image?: FigureImageIdentity
  /** `wp:extent` 声明的宽（毫米）；缺失或非法时 undefined。 */
  readonly widthMm?: number
  /** `wp:extent` 声明的高（毫米）；缺失或非法时 undefined。 */
  readonly heightMm?: number
  /** 是否存在非零 `a:srcRect` 裁剪。 */
  readonly cropped: boolean
}

/** DOCX 附图结构问题码。 */
export type DocxStructureIssueCode =
  | 'relationship-duplicate'
  | 'drawing-relationship-missing'
  | 'relationship-missing'
  | 'relationship-external'
  | 'relationship-type'
  | 'relationship-target'
  | 'media-missing'
  | 'drawing-extent-missing'

/** 一条件例结构问题。 */
export type DocxStructureIssue = {
  /** 稳定问题码。 */
  readonly code: DocxStructureIssueCode
  /** 中文说明。 */
  readonly message: string
  /** 相关正文图片顺序（0 起）；关系表级问题缺省。 */
  readonly drawingOrder?: number
}

/** 一幅正文图片的实际预览：媒体字节、内容身份与落版尺寸均取自成品 DOCX。 */
export type DocxFigurePreview = {
  /** 正文图片顺序（0 起）。 */
  readonly order: number
  /** 所在节序号（0 起）。 */
  readonly sectionIndex: number
  /** 图片关系 ID。 */
  readonly relationshipId: string
  /** `word/media/...` 条目名。 */
  readonly mediaName: string
  /** 媒体字节 SHA-256。 */
  readonly mediaSha256: string
  /** 实际嵌入媒体字节。 */
  readonly mediaBytes: Uint8Array
  /** 实际嵌入图片的内容身份。 */
  readonly image: FigureImageIdentity
  /** 显示宽（毫米）。 */
  readonly widthMm: number
  /** 显示高（毫米）。 */
  readonly heightMm: number
  /** 是否被 `a:srcRect` 裁剪。 */
  readonly cropped: boolean
}

/** 核对成品附图所需的观测结果。 */
export type DocxFigureObservation = {
  /** 正文绘制对象，按出现顺序；旧调用方的桩对象可缺省。 */
  readonly drawings?: readonly DocxDrawing[]
  /** 关系、尺寸与裁切结构问题；旧调用方的桩对象可缺省。 */
  readonly structureIssues?: readonly DocxStructureIssue[]
}

/** 解析出的 DOCX 附图结构。 */
export type DocxFigureInspection = {
  /** 关系表中的全部关系。 */
  readonly relationships: readonly DocxRelationship[]
  /** 正文绘制对象，按出现顺序。 */
  readonly drawings: readonly DocxDrawing[]
  /** 关系、尺寸与裁切结构问题。 */
  readonly structureIssues: readonly DocxStructureIssue[]
}

/** 核对完成后的一条成品附图问题。 */
export type DocxFigureIssue = {
  /** 稳定问题码。 */
  readonly code: string
  /** 中文说明。 */
  readonly message: string
}

/** 解析某个绘制对象的图片关系所依赖的媒体查找表。 */
export type DocxMediaLookup = {
  /** `word/media/...` 条目名到解压字节。 */
  readonly bytes: ReadonlyMap<string, Uint8Array>
  /** `word/media/...` 条目名到 SHA-256。 */
  readonly digests: ReadonlyMap<string, string>
}

/** 解压毫米换算：1 毫米 = 36000 EMU。 */
const EMU_PER_MM = 36_000

/** 显示尺寸比对容差（毫米）。 */
const EXTENT_TOLERANCE_MM = 0.1

/** 提取 XML 标签属性值。 */
function xmlAttribute(tag: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const match = pattern.exec(tag)
  return match === null ? undefined : match[1] ?? match[2]
}

/** 解码常见 XML 实体。 */
function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * 解析 `word/_rels/document.xml.rels` 中的关系，并报告重复 ID。
 * @param xml - 关系部件文本。
 * @returns 关系列表与结构问题。
 */
export function parseDocxRelationships(xml: string): {
  readonly relationships: readonly DocxRelationship[]
  readonly issues: readonly DocxStructureIssue[]
} {
  const relationships: DocxRelationship[] = []
  const issues: DocxStructureIssue[] = []
  const seen = new Set<string>()
  for (const match of xml.matchAll(/<Relationship\b[^>]*\/?>/gi)) {
    const tag = match[0]
    const id = xmlAttribute(tag, 'Id')
    const type = xmlAttribute(tag, 'Type')
    const target = xmlAttribute(tag, 'Target')
    if (id === undefined || type === undefined || target === undefined) continue
    if (seen.has(id)) {
      issues.push({
        code: 'relationship-duplicate',
        message: `关系 ID ${id} 重复定义，无法确定正文图片指向哪一项`,
      })
      continue
    }
    seen.add(id)
    relationships.push({
      id,
      type,
      target: decodeXml(target),
      external: (xmlAttribute(tag, 'TargetMode') ?? '').toLowerCase() === 'external',
    })
  }
  return { relationships, issues }
}

/** 把关系 Target 解析为 ZIP 内条目名。 */
function resolveTarget(target: string): string {
  const normalizedTarget = target.replace(/\\/gu, '/')
  if (normalizedTarget.startsWith('/')) return posix.normalize(normalizedTarget.slice(1))
  return posix.normalize(posix.join('word', normalizedTarget))
}

/**
 * 核对一条图片关系并解析媒体。
 * @param relationshipId - 绘制对象引用的关系 ID。
 * @param byId - 关系表映射。
 * @param media - 媒体查找表。
 * @param drawingOrder - 绘制顺序。
 * @returns 解析结果与结构问题。
 */
function resolveDrawingMedia(
  relationshipId: string,
  byId: ReadonlyMap<string, DocxRelationship>,
  media: DocxMediaLookup,
  drawingOrder: number,
): {
  readonly mediaName?: string
  readonly mediaSha256?: string
  readonly image?: FigureImageIdentity
  readonly issues: readonly DocxStructureIssue[]
} {
  const issues: DocxStructureIssue[] = []
  const relationship = byId.get(relationshipId)
  if (relationship === undefined) {
    issues.push({
      code: 'relationship-missing',
      message: `正文第 ${String(drawingOrder + 1)} 幅图片的关系 ID ${relationshipId} 不存在`,
      drawingOrder,
    })
    return { issues }
  }
  if (relationship.external) {
    issues.push({
      code: 'relationship-external',
      message: `正文第 ${String(drawingOrder + 1)} 幅图片的关系 ID ${relationshipId} 指向外部目标 ${relationship.target}，不是内嵌图片`,
      drawingOrder,
    })
    return { issues }
  }
  if (!relationship.type.endsWith('/image')) {
    issues.push({
      code: 'relationship-type',
      message: `正文第 ${String(drawingOrder + 1)} 幅图片的关系 ID ${relationshipId} 类型为 ${relationship.type}，不是图片关系`,
      drawingOrder,
    })
    return { issues }
  }
  const mediaName = resolveTarget(relationship.target)
  if (!mediaName.startsWith('word/media/')) {
    issues.push({
      code: 'relationship-target',
      message: `正文第 ${String(drawingOrder + 1)} 幅图片的关系 ID ${relationshipId} 指向 ${mediaName}，不在 word/media 内`,
      drawingOrder,
    })
    return { issues }
  }
  const bytes = media.bytes.get(mediaName)
  const digest = media.digests.get(mediaName)
  if (bytes === undefined || digest === undefined) {
    issues.push({
      code: 'media-missing',
      message: `正文第 ${String(drawingOrder + 1)} 幅图片的关系 ID ${relationshipId} 指向的媒体 ${mediaName} 不在 DOCX 中`,
      drawingOrder,
    })
    return { issues }
  }
  return {
    mediaName,
    mediaSha256: digest,
    image: inspectImageBytes(bytes),
    issues,
  }
}

/** 解析一个绘制对象内部的 extent、裁切与关系 ID。 */
function parseDrawingElement(body: string): {
  readonly relationshipId?: string
  readonly widthMm?: number
  readonly heightMm?: number
  readonly cropped: boolean
} {
  const blip = /<a:blip\b[^>]*>/i.exec(body)
  const relationshipId = blip === null
    ? undefined
    : xmlAttribute(blip[0], 'r:embed') ?? xmlAttribute(blip[0], 'r:link')
  const extent = /<wp:extent\b[^>]*>/i.exec(body)
  let widthMm: number | undefined
  let heightMm: number | undefined
  if (extent !== null) {
    const cx = Number(xmlAttribute(extent[0], 'cx'))
    const cy = Number(xmlAttribute(extent[0], 'cy'))
    if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
      widthMm = cx / EMU_PER_MM
      heightMm = cy / EMU_PER_MM
    }
  }
  const crop = /<a:srcRect\b[^>]*\/?>/i.exec(body)
  let cropped = false
  if (crop !== null) {
    for (const side of ['l', 't', 'r', 'b']) {
      const raw = xmlAttribute(crop[0], side)
      if (raw !== undefined && Number(raw) !== 0) cropped = true
    }
  }
  return {
    ...(relationshipId === undefined ? {} : { relationshipId }),
    ...(widthMm === undefined ? {} : { widthMm }),
    ...(heightMm === undefined ? {} : { heightMm }),
    cropped,
  }
}

/**
 * 解析正文中的绘制对象：
 * 逐段读取 `w:drawing`，记录所在段落/节、关系引用、显示尺寸与裁切，并解析到嵌入媒体。
 * @param documentXml - `word/document.xml` 文本。
 * @param relationshipsXml - `word/_rels/document.xml.rels` 文本；缺失时为空串。
 * @param media - `word/media` 媒体字节与摘要。
 * @returns 关系、绘制对象与结构问题。
 */
export function inspectDocxFigures(
  documentXml: string,
  relationshipsXml: string,
  media: DocxMediaLookup,
): DocxFigureInspection {
  const parsedRelationships = parseDocxRelationships(relationshipsXml)
  const relationships = parsedRelationships.relationships
  const byId = new Map(relationships.map(relationship => [relationship.id, relationship]))
  const structureIssues: DocxStructureIssue[] = [...parsedRelationships.issues]
  const drawings: DocxDrawing[] = []
  let paragraphIndex = 0
  let sectionIndex = 0
  let order = 0
  for (const paragraph of documentXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p\s*>/gi)) {
    const body = paragraph.slice(1).join('')
    for (const drawingMatch of body.matchAll(
      /<w:drawing\b[^>]*\/>|<w:drawing\b[^>]*>([\s\S]*?)<\/w:drawing\s*>/gi,
    )) {
      const drawingBody = drawingMatch.slice(1).join('')
      const parsed = parseDrawingElement(drawingBody)
      const resolved = parsed.relationshipId === undefined
        ? undefined
        : resolveDrawingMedia(parsed.relationshipId, byId, media, order)
      if (resolved === undefined) {
        structureIssues.push({
          code: 'drawing-relationship-missing',
          message: `正文第 ${String(order + 1)} 幅图片缺少 r:embed 关系 ID`,
          drawingOrder: order,
        })
      } else {
        structureIssues.push(...resolved.issues)
      }
      if (parsed.widthMm === undefined || parsed.heightMm === undefined) {
        structureIssues.push({
          code: 'drawing-extent-missing',
          message: `正文第 ${String(order + 1)} 幅图片缺少有效的 wp:extent 显示尺寸`,
          drawingOrder: order,
        })
      }
      drawings.push({
        order,
        paragraphIndex,
        sectionIndex,
        ...(parsed.relationshipId === undefined ? {} : { relationshipId: parsed.relationshipId }),
        ...(resolved?.mediaName === undefined ? {} : { mediaName: resolved.mediaName }),
        ...(resolved?.mediaSha256 === undefined ? {} : { mediaSha256: resolved.mediaSha256 }),
        ...(resolved?.image === undefined ? {} : { image: resolved.image }),
        ...(parsed.widthMm === undefined ? {} : { widthMm: parsed.widthMm }),
        ...(parsed.heightMm === undefined ? {} : { heightMm: parsed.heightMm }),
        cropped: parsed.cropped,
      })
      order += 1
    }
    if (/<w:sectPr\b/i.test(body)) sectionIndex += 1
    paragraphIndex += 1
  }
  return { relationships, drawings, structureIssues }
}

/** 毫米差值是否超出显示尺寸容差。 */
function exceedsExtentTolerance(left: number, right: number): boolean {
  return Math.abs(left - right) > EXTENT_TOLERANCE_MM
}

/**
 * 按期望核对成品 DOCX 的正文附图。
 * @param observation - 从成品解析出的绘制对象与结构问题。
 * @param expected - 期望的正文图序、落版尺寸、图片摘要与摘要指定。
 * @returns 全部不一致与结构问题；空数组表示一致。
 */
export function validateDocxFigures(
  observation: DocxFigureObservation,
  expected: DocumentFigureExpectations,
): DocxFigureIssue[] {
  const issues: DocxFigureIssue[] = (observation.structureIssues ?? []).map(issue => ({
    code: issue.code,
    message: issue.message,
  }))
  const drawings = observation.drawings ?? []
  const expectedDrawings = expected.drawings
  if (drawings.length !== expectedDrawings.length) {
    const direction = drawings.length < expectedDrawings.length ? '缺图' : '重图/多图'
    issues.push({
      code: 'figure-count-mismatch',
      message: `成品正文附图 ${String(drawings.length)} 幅，交付期望 ${String(expectedDrawings.length)} 幅（${direction}）`,
    })
  }
  const count = Math.min(drawings.length, expectedDrawings.length)
  for (let index = 0; index < count; index += 1) {
    const actual = drawings[index]
    const wanted = expectedDrawings[index]
    if (actual === undefined || wanted === undefined) continue
    const where = `正文第 ${String(index + 1)} 幅（期望图${String(wanted.figureNumber)}）`
    if (wanted.role === 'abstract-view'
      && expected.abstractFigureNumber !== undefined
      && wanted.figureNumber !== expected.abstractFigureNumber) {
      issues.push({
        code: 'figure-abstract-mismatch',
        message: `${where}的落版期望与摘要附图号 ${String(expected.abstractFigureNumber)} 不一致`,
      })
    }
    if (wanted.mediaSha256 !== actual.mediaSha256 && actual.mediaSha256 !== undefined) {
      const pixelMatch = wanted.image !== undefined && actual.image !== undefined && sameImagePixels(wanted.image, actual.image)
      if (!pixelMatch) {
        const swapped = expectedDrawings.findIndex(entry =>
          entry.order !== wanted.order && entry.mediaSha256 === actual.mediaSha256)
        const swapTarget = swapped === -1 ? undefined : expectedDrawings[swapped]
        issues.push(swapTarget === undefined
          ? {
            code: 'figure-content-mismatch',
            message: `${where}嵌入媒体 ${actual.mediaName ?? actual.mediaSha256.slice(0, 12)} 的 sha256 ${actual.mediaSha256} 与期望 ${wanted.mediaSha256} 不一致（替换嵌入图或同名不同内容）`,
          }
          : {
            code: 'figure-order-mismatch',
            message: `${where}实际是图${String(swapTarget.figureNumber)} 的媒体 ${actual.mediaSha256}（图片调序：应为图${String(wanted.figureNumber)}）`,
          })
      }
    }
    if (wanted.image !== undefined && actual.image !== undefined) {
      if (wanted.image.pixelSha256 !== undefined && actual.image.pixelSha256 !== undefined
        && wanted.image.pixelSha256 !== actual.image.pixelSha256) {
        issues.push({
          code: 'figure-content-mismatch',
          message: `${where}嵌入图片的像素摘要 ${actual.image.pixelSha256} 与期望 ${wanted.image.pixelSha256} 不一致`,
        })
      }
      if (wanted.image.widthPx !== undefined && actual.image.widthPx !== undefined
        && wanted.image.widthPx !== actual.image.widthPx) {
        issues.push({
          code: 'figure-image-mismatch',
          message: `${where}嵌入图片像素宽 ${String(actual.image.widthPx)} 与期望 ${String(wanted.image.widthPx)} 不一致`,
        })
      }
      if (wanted.image.heightPx !== undefined && actual.image.heightPx !== undefined
        && wanted.image.heightPx !== actual.image.heightPx) {
        issues.push({
          code: 'figure-image-mismatch',
          message: `${where}嵌入图片像素高 ${String(actual.image.heightPx)} 与期望 ${String(wanted.image.heightPx)} 不一致`,
        })
      }
    }
    if (actual.cropped) {
      issues.push({
        code: 'figure-crop',
        message: `${where}在页内被裁剪（存在非零 a:srcRect）`,
      })
    }
    if (wanted.widthMm !== undefined && actual.widthMm !== undefined && exceedsExtentTolerance(actual.widthMm, wanted.widthMm)) {
      issues.push({
        code: 'figure-size-mismatch',
        message: `${where}实际显示宽 ${String(actual.widthMm)} mm 与期望 ${String(wanted.widthMm)} mm 不一致（实际尺寸漂移）`,
      })
    }
    if (wanted.heightMm !== undefined && actual.heightMm !== undefined
      && exceedsExtentTolerance(actual.heightMm, wanted.heightMm)) {
      issues.push({
        code: 'figure-size-mismatch',
        message: `${where}实际显示高 ${String(actual.heightMm)} mm 与期望 ${String(wanted.heightMm)} mm 不一致（实际尺寸漂移）`,
      })
    }
    if (actual.widthMm !== undefined && actual.heightMm !== undefined
      && ((wanted.areaWidthMm !== undefined && actual.widthMm > wanted.areaWidthMm + EXTENT_TOLERANCE_MM)
        || (wanted.areaHeightMm !== undefined && actual.heightMm > wanted.areaHeightMm + EXTENT_TOLERANCE_MM))) {
      issues.push({
        code: 'figure-crop',
        message: `${where}显示尺寸 ${String(actual.widthMm)}×${String(actual.heightMm)} mm 超出可用区 ${String(wanted.areaWidthMm)}×${String(wanted.areaHeightMm)} mm，会页内裁切`,
      })
    }
  }
  const abstractOrders = new Set(expectedDrawings.filter(entry => entry.section === 'abstract_figure').map(entry => entry.order))
  const mainOrders = new Set(expectedDrawings.filter(entry => entry.section === 'figures').map(entry => entry.order))
  const abstractSections = [...new Set(drawings.filter(entry => abstractOrders.has(entry.order)).map(entry => entry.sectionIndex))]
  const mainSections = [...new Set(drawings.filter(entry => mainOrders.has(entry.order)).map(entry => entry.sectionIndex))]
  if (abstractSections.length > 1) {
    issues.push({
      code: 'figure-section-mismatch',
      message: `摘要附图跨多个节（节 ${abstractSections.join('、')}）：摘要指定必须落在单独一节`,
    })
  }
  const abstractSection = abstractSections[0]
  const hasMultipleSections = drawings.some(entry => entry.sectionIndex > 0)
  if (hasMultipleSections
    && abstractSection !== undefined
    && mainSections.some(section => section === abstractSection || section < abstractSection)) {
    issues.push({
      code: 'figure-section-mismatch',
      message: `主图与摘要附图节归属错误：摘要附图在节 ${String(abstractSection)}，主图在节 ${mainSections.join('、')}`,
    })
  }
  return issues
}

/**
 * 从成品 DOCX 的绘制对象构造复核预览。
 * @param drawings - 已解析的正文绘制对象。
 * @param media - 媒体字节与摘要。
 * @returns 可解析到媒体的绘制预览，按正文顺序；无法解析的绘制跳过（由结构问题报告）。
 */
export function docxFigurePreviews(
  drawings: readonly DocxDrawing[],
  media: DocxMediaLookup,
): DocxFigurePreview[] {
  const previews: DocxFigurePreview[] = []
  for (const drawing of drawings) {
    if (drawing.relationshipId === undefined || drawing.mediaName === undefined
      || drawing.mediaSha256 === undefined || drawing.image === undefined
      || drawing.widthMm === undefined || drawing.heightMm === undefined) continue
    const bytes = media.bytes.get(drawing.mediaName)
    if (bytes === undefined) continue
    previews.push({
      order: drawing.order,
      sectionIndex: drawing.sectionIndex,
      relationshipId: drawing.relationshipId,
      mediaName: drawing.mediaName,
      mediaSha256: drawing.mediaSha256,
      mediaBytes: bytes,
      image: drawing.image,
      widthMm: drawing.widthMm,
      heightMm: drawing.heightMm,
      cropped: drawing.cropped,
    })
  }
  return previews
}
