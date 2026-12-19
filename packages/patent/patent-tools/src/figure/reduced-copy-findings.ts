/**
 * 缩印样张的发现检测：在已量测的样张坐标系里定位细线、字形重叠、缺字、端子与图号问题。
 * @module @deepseek-ai/dsh-patent-tools/figure/reduced-copy-findings
 */

import type { FigureLayoutSummary } from './figure-layout.ts'
import { formatMm as fmtMm, boundsOfPoints } from './mm-primitives.ts'
import type { RenderCheckFinding } from './render-check-findings.ts'
import { quadCorners, textQuad, TERMINAL_ROLE } from './render-check-scan.ts'
import type { Point, Scan, ScannedText } from './render-check-scan.ts'
import { officeProfile } from './office-profile.ts'
import type { TargetOffice } from './office-profile.ts'
import { captionFigureNumber, visibleCaptionRange } from './submission-page.ts'
import type {
  ReducedCopyAssessmentIssue,
  ReducedCopyFinding,
  ReducedCopyFindingCode,
  ReducedCopyLocator,
  ReducedCopySampleKind,
  ReducedCopyThresholds,
} from './reduced-copy.ts'

/** 空 `<text>`（含自闭合）的元素匹配式：空文本不渲染任何字形。 */
const EMPTY_TEXT_ELEMENT = /<text\b[^>]*?(?:\/>|>\s*<\/text\s*>)/gi

/** 文字元素开标签匹配式。 */
const TEXT_OPEN_TAG = /<text\b/gi

/** 重叠判定的最小面积边长（毫米）：小于它视为字形框擦边。 */
const GLYPH_OVERLAP_MIN_MM = 0.01

/** 两个文本元素的轴对齐包围盒。 */
type Box = { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

/**
 * 文字元素在图面上的轴对齐包围盒（毫米）。
 * @param text - 扫描到的文字。
 * @returns 包围盒。
 */
function textBounds(text: ScannedText): Box {
  return boundsOfPoints(quadCorners(textQuad(text)))
}

/**
 * 取形状子路径顶点的包围盒中心。
 * @param shape - 扫描到的形状。
 * @returns 中心点。
 */
function shapeCenter(shape: Scan['shapes'][number]): Point {
  const bounds = boundsOfPoints(shape.subpaths.flatMap(subpath => subpath.points))
  return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
}

/** 测量结果的输入：样张身份、阈值与扫描。 */
export type MeasureContext = {
  readonly kind: ReducedCopySampleKind
  readonly sampleDigest: string
  readonly paramsDigest: string
  readonly measurementVersion: number
  readonly thresholds: ReducedCopyThresholds
  readonly svg: string
  readonly preparedInner: string
}

/**
 * 把渲染复核发现转换为带样张绑定的发现或未量测事项。
 * @param report - 渲染复核发现。
 * @param findings - 追加目标。
 * @param issues - 未量测事项追加目标。
 * @param context - 样张身份与参数摘要。
 */
export function collectRenderFindings(
  report: readonly RenderCheckFinding[],
  findings: ReducedCopyFinding[],
  issues: ReducedCopyAssessmentIssue[],
  context: MeasureContext,
): void {
  for (const finding of report) {
    if (finding.check === 'not-measured') {
      issues.push({
        code: 'not-measured',
        check: finding.check,
        message: finding.message,
        sample: context.kind,
        sampleDigest: context.sampleDigest,
        measurementVersion: context.measurementVersion,
        paramsDigest: context.paramsDigest,
      })
      continue
    }
    findings.push({
      check: finding.check,
      message: finding.message,
      severity: finding.advisory === true ? 'advisory' : 'blocking',
      sample: context.kind,
      sampleDigest: context.sampleDigest,
      measurementVersion: context.measurementVersion,
      paramsDigest: context.paramsDigest,
    })
  }
}

/**
 * 创建一条绑定样张的发现。
 * @param context - 样张身份。
 * @param check - 发现类别。
 * @param message - 说明。
 * @param locator - 可定位时的位置。
 * @returns 发现。
 */
function findingFor(
  context: MeasureContext,
  check: ReducedCopyFindingCode,
  message: string,
  locator?: ReducedCopyLocator,
): ReducedCopyFinding {
  return {
    check,
    message,
    severity: 'blocking',
    sample: context.kind,
    sampleDigest: context.sampleDigest,
    measurementVersion: context.measurementVersion,
    paramsDigest: context.paramsDigest,
    ...(locator === undefined ? {} : { locator }),
  }
}

/**
 * 细线低于部署下限的发现：定位到最细实线所在形状的中心。
 * @param scan - 扫描结果。
 * @param context - 样张身份。
 * @returns 发现；未低于下限或无内容实线时 undefined。
 */
export function strokeFinding(scan: Scan, context: MeasureContext): ReducedCopyFinding | undefined {
  const threshold = context.thresholds.minStrokeWidthMm
  if (threshold === undefined) return undefined
  let thinnest: { widthMm: number; center: Point } | undefined
  for (const shape of scan.shapes) {
    if (!shape.stroked || shape.strokeWidthMm <= 0) continue
    if (shape.hatchGroup !== undefined || shape.dashPatternMm !== undefined) continue
    if (thinnest === undefined || shape.strokeWidthMm < thinnest.widthMm) {
      thinnest = { widthMm: shape.strokeWidthMm, center: shapeCenter(shape) }
    }
  }
  if (thinnest === undefined || thinnest.widthMm >= threshold) return undefined
  return findingFor(
    context,
    'stroke-below-minimum',
    `最细实线约 ${fmtMm(thinnest.widthMm)} 毫米，低于部署内控下限 ${fmtMm(threshold)} 毫米（不是法定值）：缩小复制时可能断线或丢失，请加粗线条或减少图面内容`,
    { unit: 'mm', coordinates: { xMm: thinnest.center[0], yMm: thinnest.center[1] } },
  )
}

/**
 * 两个文字占位框重叠的发现（缩印后粘连）。
 * @param texts - 扫描到的文字。
 * @param context - 样张身份。
 * @returns 发现列表。
 */
export function glyphOverlapFindings(texts: readonly ScannedText[], context: MeasureContext): ReducedCopyFinding[] {
  const findings: ReducedCopyFinding[] = []
  const boxes = texts.map(textBounds)
  for (let left = 0; left < texts.length; left += 1) {
    for (let right = left + 1; right < texts.length; right += 1) {
      const a = boxes[left] as Box
      const b = boxes[right] as Box
      const width = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
      const height = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
      if (width <= GLYPH_OVERLAP_MIN_MM || height <= GLYPH_OVERLAP_MIN_MM) continue
      const textA = (texts[left] as ScannedText).content
      const textB = (texts[right] as ScannedText).content
      findings.push(findingFor(
        context,
        'glyph-overlap',
        `图面文字「${textA}」与「${textB}」的字形占位框重叠 ${fmtMm(width)}×${fmtMm(height)} 毫米：缩小复制后容易粘连，请拉开文字间距或删减文字`,
        {
          unit: 'mm',
          coordinates: {
            xMm: (Math.max(a.minX, b.minX) + Math.min(a.maxX, b.maxX)) / 2,
            yMm: (Math.max(a.minY, b.minY) + Math.min(a.maxY, b.maxY)) / 2,
          },
          text: `${textA} / ${textB}`,
        },
      ))
    }
  }
  return findings
}

/**
 * 端子尺寸低于部署下限的发现；端子位于端点处，缩印后过小会失去指向。
 * @param scan - 扫描结果。
 * @param context - 样张身份。
 * @returns 发现列表。
 */
export function terminalFindings(scan: Scan, context: MeasureContext): ReducedCopyFinding[] {
  const threshold = context.thresholds.minTerminalMm
  if (threshold === undefined) return []
  const findings: ReducedCopyFinding[] = []
  for (const shape of scan.shapes) {
    if (shape.role !== TERMINAL_ROLE) continue
    const bounds = boundsOfPoints(shape.subpaths.flatMap(subpath => subpath.points))
    const extent = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
    if (extent >= threshold) continue
    findings.push(findingFor(
      context,
      'terminal-below-minimum',
      `引线端点端子约 ${fmtMm(extent)} 毫米，低于部署内控下限 ${fmtMm(threshold)} 毫米（不是法定值）：缩印后端点可能不可辨，请放大端子或改用箭头`,
      {
        unit: 'mm',
        coordinates: {
          xMm: (bounds.minX + bounds.maxX) / 2,
          yMm: (bounds.minY + bounds.maxY) / 2,
        },
      },
    ))
  }
  return findings
}

/**
 * 缺少字形（空 `<text>` 或源有文字但样张未量测到文字）的发现。
 * @param scan - 扫描结果。
 * @param context - 样张身份。
 * @returns 发现；不缺字时 undefined。
 */
export function missingGlyphFinding(scan: Scan, context: MeasureContext): ReducedCopyFinding | undefined {
  const emptyCount = (context.preparedInner.match(EMPTY_TEXT_ELEMENT) ?? []).length
  const sourceCount = (context.preparedInner.match(TEXT_OPEN_TAG) ?? []).length
  if (emptyCount === 0 && !(sourceCount > 0 && scan.texts.length === 0)) return undefined
  return findingFor(
    context,
    'glyph-missing',
    `图面存在未渲染文字（空 <text> ${String(emptyCount)} 处，源文字元素 ${String(sourceCount)} 个、量测到 ${String(scan.texts.length)} 个）：缩印后会缺字，请修正文字内容或字体`,
  )
}

/**
 * 图号核对：图内图号须唯一且与期望图号一致；页下图号须写法合法且与期望一致。
 * @param context - 样张身份。
 * @param sample - 样张 SVG。
 * @param layout - 布局记录（决定图号角色）。
 * @param expectedFigureNumber - 期望图号。
 * @param caption - 页下图号文字。
 * @param office - 目标法域，决定图号写法。
 * @returns 发现与未评估事项。
 */
export function figureNumberChecks(
  context: MeasureContext,
  sample: string,
  layout: FigureLayoutSummary,
  expectedFigureNumber: number | undefined,
  caption: string | undefined,
  office: TargetOffice = 'cnipa',
): { findings: ReducedCopyFinding[]; issues: ReducedCopyAssessmentIssue[] } {
  const findings: ReducedCopyFinding[] = []
  const issues: ReducedCopyAssessmentIssue[] = []
  const profile = officeProfile(office)
  if (layout.captionRole === 'in-image') {
    const captions = visibleCaptionRange(sample, profile).captions
    if (captions.length === 0) {
      findings.push(findingFor(context, 'figure-number', '图号角色声明在图内，但样张中找不到可见图号：缩印后会缺图号', { unit: 'mm' }))
    } else if (captions.length > 1) {
      findings.push(findingFor(
        context,
        'figure-number',
        `样张中有 ${String(captions.length)} 个可见图号（${captions.join('、')}）：图号重复绘制，缩印后图号会粘连或混淆`,
        { unit: 'mm', text: captions.join(' / ') },
      ))
    } else {
      const text = captions[0] as string
      const number = captionFigureNumber(profile, text)
      if (number === undefined) {
        findings.push(findingFor(context, 'figure-number', `样张图号「${text}」不是可识别的「图N」写法`, { unit: 'mm', text }))
      } else if (expectedFigureNumber !== undefined && number !== expectedFigureNumber) {
        findings.push(findingFor(
          context,
          'figure-number',
          `样张图号「${text}」与期望图号 ${String(expectedFigureNumber)} 不一致：缩印后图序会错位`,
          { unit: 'mm', text },
        ))
      }
    }
    return { findings, issues }
  }
  if (layout.captionRole === 'page') {
    if (caption === undefined) {
      issues.push({
        code: 'not-assessed',
        check: 'figure-number',
        message: '页下图号未随样张给出，无法核对图号写法与图序',
        sample: context.kind,
        sampleDigest: context.sampleDigest,
        measurementVersion: context.measurementVersion,
        paramsDigest: context.paramsDigest,
      })
      return { findings, issues }
    }
    const number = captionFigureNumber(profile, caption)
    if (number === undefined) {
      findings.push(findingFor(context, 'figure-number', `页下图号「${caption}」不是可识别的「图N」写法`, { unit: 'mm', text: caption }))
    } else if (expectedFigureNumber !== undefined && number !== expectedFigureNumber) {
      findings.push(findingFor(
        context,
        'figure-number',
        `页下图号「${caption}」与期望图号 ${String(expectedFigureNumber)} 不一致：图序会错位`,
        { unit: 'mm', text: caption },
      ))
    }
  }
  return { findings, issues }
}
