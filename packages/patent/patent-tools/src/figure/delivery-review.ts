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
 * `<image>` 按词法与引用判定：注释、CDATA、脚本文本与 `metadata`/`title`/`desc` 里的不算图面内容；
 * `defs`/`symbol` 里的位图只在被渲染语境中的 `<use>`（直接或间接）实例化时才算绘制；引用无法解析时
 * 报未评估的位图容器，不给照片阻断。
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

import { parseMarkupElements } from '@deepseek-ai/dsh-patent-core'
import type { FigureContentIdentity, MarkupElement, PatentType } from '@deepseek-ai/dsh-patent-core'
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

/** 不渲染的文本容器：其中的 `<image>` 只是说明、样式或脚本文本。 */
const TEXT_ONLY_CONTAINERS: ReadonlySet<string> = new Set(['metadata', 'title', 'desc', 'style', 'script'])

/** 只能经 `<use>` 实例化的定义容器。 */
const USE_DEFINITION_CONTAINERS: ReadonlySet<string> = new Set(['defs', 'symbol'])

/** 引用方式不在本检查解析范围内的容器：其中的位图是否绘制无法判定。 */
const UNRESOLVED_CONTAINERS: ReadonlySet<string> = new Set([
  'pattern', 'mask', 'marker', 'clippath', 'filter', 'switch', 'foreignobject',
])

/** 元素所处的渲染语境。 */
type RenderContext = 'text' | 'definition' | 'unresolved' | 'rendered'

/** 元素的语境，以及引用后会把该元素带进渲染树的 id。 */
type Placement = { readonly context: RenderContext; readonly ids: ReadonlySet<string> }

/**
 * 登记元素自身声明的 id。
 * @param element - 待读的元素。
 * @param ids - 收集到的 id。
 */
function readId(element: MarkupElement, ids: Set<string>): void {
  const value = element.attributes['id']
  if (value !== undefined) ids.add(value)
}

/**
 * 判定元素所处的渲染语境，并收集引用后会把该元素带进渲染树的 id。
 *
 * 定义容器之外的祖先不计入：`defs` 的内容即使随外层被引用也不渲染；`symbol` 自身可被 `<use>`
 * 引用，它的 id 计入。
 * @param element - 待判定的元素。
 * @returns 语境与 id 集合。
 */
function placementOf(element: MarkupElement): Placement {
  let context: RenderContext = 'rendered'
  let boundaryReached = false
  const ids = new Set<string>()
  for (let current: MarkupElement | undefined = element; current !== undefined; current = current.parent) {
    const name = current.name.toLowerCase()
    if (TEXT_ONLY_CONTAINERS.has(name)) return { context: 'text', ids }
    if (boundaryReached) continue
    if (UNRESOLVED_CONTAINERS.has(name) || USE_DEFINITION_CONTAINERS.has(name)) {
      boundaryReached = true
      context = UNRESOLVED_CONTAINERS.has(name) ? 'unresolved' : 'definition'
      if (name === 'symbol') readId(current, ids)
      continue
    }
    readId(current, ids)
  }
  return { context, ids }
}

/**
 * 判断一组 id 里是否有已被实例化的。
 * @param ids - 元素的 id 集合。
 * @param instantiated - 已实例化的 id。
 * @returns 有交集时为 true。
 */
function hasInstantiated(ids: ReadonlySet<string>, instantiated: ReadonlySet<string>): boolean {
  for (const id of ids) {
    if (instantiated.has(id)) return true
  }
  return false
}

/**
 * 读 `<use>` 指向的本文档 id。
 * @param use - 一个 `<use>` 元素。
 * @returns 去掉 `#` 的 id；没有 href 或指向外部文档时 undefined。
 */
function useTarget(use: MarkupElement): string | undefined {
  const href = use.attributes['href'] ?? use.attributes['xlink:href']
  if (href === undefined || !href.startsWith('#')) return undefined
  return href.slice(1)
}

/**
 * 判断一个 `<use>` 的引用是否本文档解析不了。
 * @param use - 一个 `<use>` 元素。
 * @returns 位于未解析容器内或指向外部文档时为 true。
 */
function isUnresolvedReference(use: MarkupElement): boolean {
  if (placementOf(use).context === 'unresolved') return true
  const href = use.attributes['href'] ?? use.attributes['xlink:href']
  return href !== undefined && !href.startsWith('#')
}

/**
 * 求渲染语境里的 `<use>` 直接或间接实例化的 id 集合。
 *
 * 定义容器里的 `<use>` 要等它所在的定义被实例化后才生效：先登记「定义 id → 目标」，再从渲染语境的
 * 目标出发传播；集合在遍历中增长，被激活的目标又会激活更深一层的定义。
 * @param uses - 文档里的全部 `<use>` 元素。
 * @returns 被实例化的 id。
 */
function instantiatedIds(uses: readonly MarkupElement[]): ReadonlySet<string> {
  const instantiated = new Set<string>()
  const waiting = new Map<string, string[]>()
  for (const use of uses) {
    const { context, ids } = placementOf(use)
    const target = useTarget(use)
    if (context === 'rendered') {
      if (target !== undefined) instantiated.add(target)
      continue
    }
    if (context !== 'definition' || target === undefined) continue
    for (const id of ids) {
      const targets = waiting.get(id)
      if (targets === undefined) waiting.set(id, [target])
      else targets.push(target)
    }
  }
  for (const id of instantiated) {
    for (const target of waiting.get(id) ?? []) instantiated.add(target)
  }
  return instantiated
}

/** 图面里 `<image>` 的渲染判定。 */
type ImageVerdict = 'rendered' | 'unresolved' | 'not-rendered'

/**
 * 判定图面里是否有会绘制的 `<image>`。
 * @param svg - 完整 SVG 文本。
 * @returns `rendered` 确有会绘制的位图容器；`unresolved` 引用无法解析；`not-rendered` 没有会绘制的位图容器。
 */
function imageVerdict(svg: string): ImageVerdict {
  const elements = parseMarkupElements(svg)
  const images = elements.filter(element => element.name.toLowerCase() === 'image')
  if (images.length === 0) return 'not-rendered'
  const uses = elements.filter(element => element.name.toLowerCase() === 'use')
  const unresolvedReference = uses.some(isUnresolvedReference)
  const instantiated = instantiatedIds(uses)
  let verdict: ImageVerdict = 'not-rendered'
  for (const image of images) {
    const placement = placementOf(image)
    if (placement.context === 'text') continue
    if (placement.context === 'unresolved') return 'unresolved'
    if (placement.context === 'rendered') return 'rendered'
    if (hasInstantiated(placement.ids, instantiated)) return 'rendered'
    if (unresolvedReference) verdict = 'unresolved'
  }
  return verdict
}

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

  const images = imageVerdict(svg)
  if (images === 'rendered') {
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
  } else if (images === 'unresolved') {
    findings.push({
      check: 'figure-raster-container',
      notAssessed: true,
      message: '图面定义里含位图容器（<image>），其引用无法解析，无法判定是否绘制：需人工确认图面是否实际含位图；实用新型的附图应当表示形状、构造（《专利审查指南》第一部分第二章 7.3）',
    })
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
      .filter(shape => shape.stroked)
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
