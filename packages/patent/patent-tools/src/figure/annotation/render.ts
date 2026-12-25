/**
 * 标注补丁的预览再渲染：补丁只改 PDIR-S，几何由 Solver 重算，SVG 由 PDIR-G
 * 序列化。渲染层不解释标注目标、不移动文字、不修补引线；这些都在 Solver。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation/render
 */

import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatch,
  DrawingArtifact,
  Geometry,
  GeometryLineStyle,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import type { DrawingStyle, ResolvedStyle } from '../drawing-style.ts'
import { svgIdentityForGeometry } from '../geometry-owner.ts'
import { svgIdentityAttributes } from '../svg-identity.ts'
import { escapeXmlAttribute, fmt } from '../vector-figure.ts'
import { AnnotationBridgeError, applyAnnotationPatch, assertAnnotationPatch } from './bridge.ts'
import { solveAnnotationPatch } from '../solver/annotation.ts'

/** 面板模式：窄模式只改文字与视图名，不承诺几何稳定。 */
export type AnnotationPatchMode = 'full' | 'narrow'

/** 再渲染输入。 */
export type AnnotationRenderInput = {
  readonly artifact: DrawingArtifact
  /** artifact 的旧 PDIR-G；作为非标注图元的基准。 */
  readonly base: PdirGeometry
  readonly patch: AnnotationPatch
  /** 已解析体例；其摘要必须与 artifact 的 `styleRef.digest` 一致。 */
  readonly style: ResolvedStyle
  readonly mode?: AnnotationPatchMode
}

/** 再渲染结果。 */
export type AnnotationRenderResult = {
  /** 补丁后的 PDIR-S；旧语义确认已被清除。 */
  readonly pdir: PdirSemantic
  /** 补丁后的 PDIR-G。 */
  readonly geometry: PdirGeometry
  /** canonical PDIR-G 正文；可作为新的 `geometryContent`。 */
  readonly geometryText: string
  /** 由 PDIR-G 序列化的 SVG；未改写旧 SVG。 */
  readonly svgText: string
  /** 新 SVG 的完整 SHA-256。 */
  readonly svgSha256: string
  /** 是否允许进入正式交付审批；窄模式恒为 false。 */
  readonly deliveryReceiptEligible: boolean
}

/** 渲染失败。 */
export class AnnotationRenderError extends Error {
  /** 稳定失败分类。 */
  readonly code: 'stale-style' | 'style-missing' | 'shape-unsupported'

  /**
   * @param code - 稳定失败分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: AnnotationRenderError['code'], message: string) {
    super(message)
    this.name = 'AnnotationRenderError'
    this.code = code
  }
}

/**
 * 应用补丁并通过 Solver 再渲染。
 *
 * 全量模式允许四类操作，但产物仍需重新取得语义与交付审批；窄模式只允许改名与
 * 改视图名，明确不承诺几何稳定，也不产生正式交付的资格。
 * @param input - artifact、旧 PDIR-G、补丁与体例。
 * @returns 新 PDIR-S、PDIR-G、SVG 与哈希。
 * @throws AnnotationBridgeError 补丁绑定或范围不合法、旧 artifact 被拒时。
 * @throws AnnotationRenderError 体例摘要不符或图元形状不可序列化时。
 */
export function renderAnnotatedFigure(input: AnnotationRenderInput): AnnotationRenderResult {
  if (input.style.digest !== input.artifact.styleRef.digest) {
    throw new AnnotationRenderError('stale-style', '体例摘要与 artifact 的 styleRef 不符；请按原体例重算')
  }
  const mode = input.mode ?? 'full'
  if (mode === 'narrow') assertNarrowPatch(input.patch)
  assertAnnotationPatch(input.patch, input.artifact, input.base)
  const pdir = applyAnnotationPatch(input.artifact.pdir, input.artifact.figureId, input.patch)
  const geometry = solveAnnotationPatch({
    sourcePdir: input.artifact.pdir,
    pdir,
    figureId: input.artifact.figureId,
    base: input.base,
    patch: input.patch,
  })
  const figure = requireFigure(pdir, input.artifact.figureId)
  const svgText = renderPdirGeometry(geometry, figure, input.style.style)
  return {
    pdir,
    geometry,
    geometryText: canonicalJson(geometry),
    svgText,
    svgSha256: sha256Hex(svgText),
    deliveryReceiptEligible: mode === 'full',
  }
}

/** 窄模式只允许改名与改视图名。 */
function assertNarrowPatch(patch: AnnotationPatch): void {
  const forbidden = patch.ops.find(op => op.op === 'move-annotation' || op.op === 'remove-numeral')
  if (forbidden !== undefined) {
    throw new AnnotationBridgeError(
      'scope-forbidden',
      `窄 patch 模式只允许 relabel 与 set-view-name；收到 ${forbidden.op}`,
    )
  }
}

/** 线型的规范虚线节奏（毫米）；与旧 SVG 通路的返回消息虚线一致。 */
const DASH_PATTERNS: Partial<Record<GeometryLineStyle, string>> = {
  dashed: '1.5 1',
  dotted: '0.5 1',
  'dash-dot': '8 2 0.4 2',
}

/**
 * 把 PDIR-G 序列化为独立 SVG。
 *
 * 图元顺序、坐标、体例指针与类型化呈现属性逐项保留；隐藏图元不输出。旧版
 * 缺少呈现属性的图元按原序列化结果写出（空心、实线、文字默认锚点），不伪造
 * 新版本样式。本函数不做布局、碰撞或锚点选择。
 * @param geometry - 已求解 PDIR-G。
 * @param figure - 对应 PDIR-S 图；用于标注身份。
 * @param style - 已解析体例。
 * @returns 完整 SVG 文本（末尾含换行）。
 * @throws AnnotationRenderError 体例指针缺失或图元形状未登记时。
 */
export function renderPdirGeometry(
  geometry: PdirGeometry,
  figure: PdirFigure,
  style: DrawingStyle,
): string {
  const width = fmt(geometry.widthMm)
  const height = fmt(geometry.heightMm)
  const body = geometry.elements.flatMap((element) => {
    const rendered = renderElement(element, figure, style)
    return rendered === undefined ? [] : [rendered]
  }).join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">`,
    '  <g fill="none" stroke="#000000" stroke-linecap="round" stroke-linejoin="round">',
    indent(body),
    '  </g>',
    '</svg>',
    '',
  ].join('\n')
}

/** 缩进一段正文。 */
function indent(body: string): string {
  return body.split('\n').map(line => `    ${line}`).join('\n')
}

/**
 * 序列化单个图元。
 * @param element - PDIR-G 图元。
 * @param figure - 对应 PDIR-S 图。
 * @param style - 已解析体例。
 * @returns SVG 片段；隐藏图元返回 undefined。
 */
function renderElement(element: Geometry, figure: PdirFigure, style: DrawingStyle): string | undefined {
  if (element.visibility === 'hidden') return undefined
  const identity = svgIdentityAttributes(svgIdentityForGeometry(element, figure.annotations))
  const shape = element.shape
  if (shape.kind === 'text') {
    const fontSize = resolveNumber(style, element.appearance.stylePointer)
    const anchor = element.textAnchor === undefined ? '' : ` text-anchor="${element.textAnchor}"`
    const direction = element.textDirection === 'vertical-up'
      ? ` transform="rotate(-90 ${fmt(shape.origin.xMm)} ${fmt(shape.origin.yMm)})"`
      : ''
    return `<text x="${fmt(shape.origin.xMm)}" y="${fmt(shape.origin.yMm)}" fill="#000000" stroke="none"`
      + ` font-family="${escapeXmlAttribute(style.fonts.family)}" font-size="${fmt(fontSize)}"${anchor}${direction}`
      + ` data-dsh-role="${element.role}"${identity}>`
      + `${escapeXmlAttribute(shape.text)}</text>`
  }
  const strokeWidth = resolveNumber(style, element.appearance.stylePointer)
  const fill = element.fill === 'solid' ? '#000000' : 'none'
  const fillRule = element.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : ''
  const lineStyle = element.lineStyle ?? 'solid'
  const dash = DASH_PATTERNS[lineStyle]
  let stroke: string
  if (lineStyle === 'none') {
    stroke = ' stroke="none"'
  } else {
    const dashAttr = dash === undefined ? '' : ` stroke-dasharray="${dash}"`
    stroke = ` stroke="#000000"${dashAttr} stroke-width="${fmt(strokeWidth)}"`
  }
  const hatch = element.hatchGroup === undefined ? '' : ` data-dsh-hatch-group="${String(element.hatchGroup)}"`
  const attrs = ` fill="${fill}"${fillRule}${stroke}`
    + ` data-dsh-role="${element.role}"${hatch}${identity}`
  switch (shape.kind) {
    case 'line':
      return `<line x1="${fmt(shape.from.xMm)}" y1="${fmt(shape.from.yMm)}" x2="${fmt(shape.to.xMm)}" y2="${fmt(shape.to.yMm)}"${attrs}/>`
    case 'polyline': {
      const points = shape.points.map(point => `${fmt(point.xMm)},${fmt(point.yMm)}`).join(' ')
      return shape.closed
        ? `<polygon points="${points}"${attrs}/>`
        : `<polyline points="${points}"${attrs}/>`
    }
    case 'circle':
      return `<circle cx="${fmt(shape.center.xMm)}" cy="${fmt(shape.center.yMm)}" r="${fmt(shape.radiusMm)}"${attrs}/>`
    case 'path':
      return `<path d="${escapeXmlAttribute(shape.d)}"${attrs}/>`
    case 'raw':
      // 片段自带毫米坐标与描边；只补身份属性，不套外层 `fill="none"` 组的样式。
      return `<g data-dsh-role="${element.role}"${identity}>${shape.svg}</g>`
  }
}

/** 按 JSON Pointer 从体例取数值。 */
function resolveNumber(style: DrawingStyle, pointer: string): number {
  const value = resolvePointer(style, pointer)
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new AnnotationRenderError('style-missing', `体例指针 ${pointer} 必须指向正数`)
  }
  return value
}

/** 解析形如 `/fonts/bodyMm` 的 JSON Pointer。 */
function resolvePointer(root: DrawingStyle, pointer: string): unknown {
  if (!pointer.startsWith('/')) {
    throw new AnnotationRenderError('style-missing', `体例指针必须以 / 开头：${pointer}`)
  }
  let current: unknown = root
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      throw new AnnotationRenderError('style-missing', `体例指针 ${pointer} 在 ${key} 处无法继续`)
    }
    current = (current as Readonly<Record<string, unknown>>)[key]
  }
  return current
}

/** 取图；artifact 校验已保证存在。 */
function requireFigure(pdir: PdirSemantic, figureId: string): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  /* v8 ignore next -- artifact 校验已保证图存在；缺失是运行时缺陷。 */
  if (figure === undefined) throw new AnnotationRenderError('shape-unsupported', `PDIR 中没有图 ${figureId}`)
  return figure
}
