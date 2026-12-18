/**
 * Delivery review for a finished drawing: findings that only make sense on the
 * artefact about to be filed, not on the drawing's input description.
 *
 * A sheet caption (`data-dsh-role="caption"`) leaves the wording check only when its
 * baseline sits strictly below the ink of everything that is not a caption or a sheet
 * number. A legacy sheet number (`data-dsh-role="sheet-number"`) always leaves that
 * check; current figure output no longer writes one. A view name
 * (`data-dsh-role="view-name"`, e.g. `A-A`) always leaves that check as a necessary
 * word. The role is read from the `<text>`
 * element itself. `figureWordingWarnings` stays a string check so input labels without
 * coordinates are not exempted. The role is declared in the SVG, so an SVG handed to
 * `verify_patent_figure` can declare it too; the finding is advisory, so this is not a
 * trust boundary.
 *
 * The checks are deterministic and read the SVG source. They cover four items
 * the input-side checks do not see: raster/photo content (`<image>`), a frame
 * drawn around the whole sheet, landscape orientation, and non-essential words
 * already measured by {@link figureWordingWarnings}.
 *
 * 照片在实用新型下阻断（附图应表示形状、构造），发明下只提示；级别由
 * `drawingRuleSet` 的 `figure-photo` 结论给出。横向提示的法定依据按目标法域
 * 给出，非中国法域降为提示。
 *
 * Legal basis: 《专利审查指南》第一部分第一章 4.3 (drawings are vertical,
 * photographs only in special cases, no annotations beyond necessary words),
 * 第一部分第二章 7.3 (utility-model drawings show the claimed shape and structure).
 * @module @deepseek-ai/dsh-patent-tools/figure/delivery-review
 */

import type { FigureContentIdentity, PatentType } from '@deepseek-ai/dsh-patent-core'
import { isNumeralToken } from './numeral-token.ts'
import type { TargetOffice } from './office-profile.ts'
import { RENDER_CURVE_TOLERANCE_MM, polyBounds } from './render-check-findings.ts'
import { figureRuleVerdict } from './registry.ts'
import { quadCorners, scanSvg, textQuad } from './render-check-scan.ts'
import type { Point, Scan, ScannedText } from './render-check-scan.ts'
import { figureWordingWarnings } from './wording-rules.ts'
import type { DeliveryFindingCode, FigureFinding } from './render-finding.ts'

/** 落版页图号。只有基线在图形墨迹底边之下时才移出用语检查。 */
const CAPTION_ROLE = 'caption'

/** 旧落版页页码。整段移出用语检查，不要求它写成「图N」；当前输出不再写该角色。 */
const SHEET_NUMBER_ROLE = 'sheet-number'

/**
 * 视图名（如 `A-A`）。剖视图的必需词语（《专利审查指南》第一部分第一章 4.3
 * 允许附图中的必需词语），整段移出用语检查。
 */
const VIEW_NAME_ROLE = 'view-name'

/** 一条交付复核发现；类别收窄到交付复核产出的四个稳定标识。 */
export type DeliveryFinding = Omit<FigureFinding, 'check'> & {
  /** Stable identifier, e.g. `figure-photo`. */
  readonly check: DeliveryFindingCode
}

/** 交付复核的可选口径。 */
export type DeliveryReviewOptions = {
  /** 目标法域：横向提示的法定依据据此选择；缺省按中国口径。 */
  office?: TargetOffice
  /** 申请类型：实用新型的照片发现升为阻断级；缺省按发明口径提示。 */
  patentType?: PatentType
  /**
   * 单图内容、来源与用途标识。`source=photo` 表示已确认照片，`source=line-art`
   * 表示已确认线稿；缺省时 `<image>` 只报位图容器，不等同照片。
   */
  figureContent?: FigureContentIdentity
}

/** A closed shape covering at least this share of both canvas axes is a sheet frame. */
const FULL_SHEET_RATIO = 0.9

/** Landscape tolerance: a square or nearly square drawing is not landscape. */
const LANDSCAPE_RATIO = 1.05

/**
 * Review a finished SVG drawing at the delivery gate.
 * @param svg - complete SVG text (already validated by the caller's render check).
 * @param options - 目标法域与申请类型；缺省按中国、发明口径判定。
 * @returns findings in report order; empty when none of the four checks hits.
 */
export function checkFigureDelivery(svg: string, options: DeliveryReviewOptions = {}): DeliveryFinding[] {
  const findings: DeliveryFinding[] = []
  // 曲线必须展平后量测：弦近似会低估弧的最低点，让压在弧内的图号被错误豁免。
  const scan = scanSvg(svg, { curveToleranceMm: RENDER_CURVE_TOLERANCE_MM })

  if (/<image\b/i.test(svg)) {
    const declared = options.figureContent?.source
    if (declared === 'photo') {
      const blocking = figureRuleVerdict(options.patentType ?? 'invention', 'figure-photo') === 'blocking'
      const exception = options.figureContent?.photoExceptionConfirmed === true
      if (blocking && !exception) {
        findings.push({
          check: 'figure-photo',
          message: '图面含照片：实用新型的附图应当表示产品的形状、构造，照片不表示形状构造（《专利审查指南》第一部分第二章 7.3），请改用线条图',
        })
      } else if (blocking) {
        findings.push({
          check: 'figure-photo',
          advisory: true,
          message: '图面含照片：已确认照片例外，按经确认的例外处理（《专利审查指南》第一部分第二章 7.3）',
        })
      } else {
        findings.push({
          check: 'figure-photo',
          advisory: true,
          message: '图面含照片：《专利审查指南》第一部分第一章 4.3 只在特殊情况下允许照片，请确认属于允许情形，否则改用线条图',
        })
      }
    } else if (declared !== 'line-art') {
      findings.push({
        check: 'figure-raster-container',
        notAssessed: true,
        message: '图面嵌有位图容器（<image>）：容器不等同照片，需补充线稿或照片内容证据（figure_content）并经人工确认；实用新型的附图应当表示形状、构造（《专利审查指南》第一部分第二章 7.3）',
      })
    }
  }

  const { widthMm, heightMm } = scan
  if (widthMm !== undefined && heightMm !== undefined && widthMm > heightMm * LANDSCAPE_RATIO) {
    const cnipa = options.office === undefined || options.office === 'cnipa'
    const size = `${String(Math.round(widthMm * 10) / 10)}×${String(Math.round(heightMm * 10) / 10)} 毫米`
    findings.push({
      check: 'figure-orientation',
      message: cnipa
        ? `图为横向（${size}）：附图应竖向绘制；确需横放时图顶朝左（《专利审查指南》第一部分第一章 4.3）`
        : `图为横向（${size}）：附图应竖向绘制；确需横放时整案的图顶朝向保持一致`,
      ...(cnipa ? {} : { advisory: true }),
    })
  }

  if (widthMm !== undefined && heightMm !== undefined) {
    const frame = scan.shapes
      .flatMap(shape => shape.subpaths.filter(subPath => subPath.closed))
      .map(subPath => polyBounds(subPath.points))
      .find(bounds =>
        bounds.maxX - bounds.minX >= widthMm * FULL_SHEET_RATIO
        && bounds.maxY - bounds.minY >= heightMm * FULL_SHEET_RATIO,
      )
    if (frame !== undefined) {
      findings.push({
        check: 'figure-frame',
        message: '图面画有覆盖整幅图纸的边框：附图不应加整幅框线，请删除外框，保留视图自身的轮廓',
      })
    }
  }

  const labels = wordingTexts(scan).map(text => text.content)
  const numerals = labels.filter(label => isNumeralToken(label))
  for (const warning of figureWordingWarnings(labels, numerals)) {
    findings.push({ check: 'figure-wording', message: warning })
  }

  return findings
}

/**
 * 参与图面用语检查的文字。
 *
 * 页码整段退出。图号仅在 `data-dsh-role="caption"` 且基线严格低于不含图号和页码的墨迹底边时退出。
 * 没有可量测墨迹时不豁免图号：没有参照底边就不能声称它在图形正下方。
 * 角色只认该 `<text>` 自身，比较不加容差；角色由 SVG 声明，外部 SVG 同样可以自报，该检查只是提示级发现。
 * @param scan - 已遍历的 SVG。
 * @returns 仍要送进用词规则的文字。
 */
function wordingTexts(scan: Scan): ScannedText[] {
  const inkBottom = inkBottomExcludingChrome(scan)
  return scan.texts.filter((text) => {
    if (text.role === SHEET_NUMBER_ROLE || text.role === VIEW_NAME_ROLE) return false
    return !(text.role === CAPTION_ROLE && inkBottom !== undefined && text.baseline[1] > inkBottom)
  })
}

/**
 * 不含落版图号和页码的墨迹底边（根坐标最大 y）。
 * @param scan - 已遍历的 SVG。
 * @returns 底边；没有顶点也没有其余文字时 undefined。
 */
function inkBottomExcludingChrome(scan: Scan): number | undefined {
  const points: Point[] = [
    ...scan.shapes.flatMap(shape => shape.subpaths.flatMap(subpath => subpath.points)),
    ...scan.texts
      .filter(text => text.role !== CAPTION_ROLE && text.role !== SHEET_NUMBER_ROLE && text.role !== VIEW_NAME_ROLE)
      .flatMap(text => [...quadCorners(textQuad(text))]),
  ]
  return points.length === 0 ? undefined : polyBounds(points).maxY
}
