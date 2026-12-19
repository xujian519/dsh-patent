/**
 * Deterministic synthetic inputs for the patent figure engine benchmark.
 *
 * Every sample is generated from fixed constants: no recorded Sessions, user
 * cases, network services, or random numbers. Both a normal case and a stress
 * case exist for each measured bottleneck so a slow stress result can be
 * compared against a realistic baseline.
 *
 * @module patent-figure-bench/fixtures
 */

import { deflateSync } from 'node:zlib'
import { buildFlowchartDOT } from '@deepseek-ai/dsh-patent-tools/src/figure/primitives/dot-builder.ts'
import type { FlowchartStep } from '@deepseek-ai/dsh-patent-tools/src/figure/primitives/dot-builder.ts'
import type { PlotDiagramInput } from '@deepseek-ai/dsh-patent-tools/src/figure/primitives/plot-layout.ts'

/** Normal and stress node counts for hierarchical flowcharts. */
export const FLOWCHART_NORMAL_NODES = 20
export const FLOWCHART_STRESS_NODES = 1000

/** Stress node count for Inkscape text-to-path, kept large enough to exceed the SVG output cap. */
export const OUTLINE_STRESS_NODES = 150

/** Smallest flowchart node count whose outlined SVG exceeds the 2,000,000-byte cap on the recorded host. */
export const OUTLINE_CAP_MINIMAL_NODES = 62

/** Normal and stress node counts for force-directed Graphviz layouts. */
export const FDP_NORMAL_NODES = 20
export const FDP_STRESS_NODES = 200

/** Normal and stress dense-annotation counts (leaders, outlines, and labels). */
export const DENSE_NORMAL_COUNT = 20
export const DENSE_STRESS_COUNT = 200

/** Normal and stress complex-hole counts for hatch validation and section layout. */
export const HOLES_NORMAL_COUNT = 20
export const HOLES_STRESS_COUNT = 120

/** Stress hole count for pure ring classification, where the pairwise loop dominates. */
export const GEOMETRY_HOLES_STRESS_COUNT = 200

/** Vertices per sampled circular hole. */
export const HOLE_VERTICES = 64

/** Normal and stress Chinese legend entry counts. */
export const WRAP_NORMAL_ENTRIES = 6
export const WRAP_STRESS_ENTRIES = 40

/** Font size used for width estimation and the Inkscape ink-box query. */
export const FONT_SIZE_MM = 3.5

/** CJK strings used to compare estimated widths with rendered ink widths. */
export const FONT_METRIC_CJK_STRINGS: readonly string[] = [
  '壳体',
  '限位套固定装置弹簧支撑结构',
  '温度传感器',
  '获取待处理参数',
  '参数是否有效',
  '返回校验失败提示',
  '接地1',
  '数据处理方法及装置',
  '温度(℃)',
]

/** Mixed Latin and punctuation strings used to expose estimate bias outside CJK glyphs. */
export const FONT_METRIC_MIXED_STRINGS: readonly string[] = [
  '图1',
  'GND',
  'R1',
  'C12',
  'CPU',
  'a',
  'i',
  'W',
  'MWWM',
  '0123456789',
  '，。；：',
]

/** All strings rendered by the font-metric accuracy sample. */
export const FONT_METRIC_STRINGS: readonly string[] = [
  ...FONT_METRIC_CJK_STRINGS,
  ...FONT_METRIC_MIXED_STRINGS,
]

/**
 * Build a deterministic CHAIN flowchart with Chinese labels.
 * @param nodeCount - Number of steps, at least 2.
 * @param fontName - Font family written into the DOT graph.
 * @returns DOT source.
 */
export function flowchartDot(nodeCount: number, fontName: string): string {
  if (!Number.isInteger(nodeCount) || nodeCount < 2) {
    throw new RangeError(`流程图节点数至少为 2：${String(nodeCount)}`)
  }
  const midpoint = Math.floor(nodeCount / 2)
  const steps: FlowchartStep[] = Array.from({ length: nodeCount }, (_, index) => {
    const terminal = index === 0 || index === nodeCount - 1
    let label: string
    if (index === 0) label = '开始'
    else if (index === nodeCount - 1) label = '结束'
    else label = `处理步骤${String(index)}：校验输入参数并记录结果`
    let next: FlowchartStep['next']
    if (index === nodeCount - 1) {
      next = []
    } else {
      let edgeLabel: string
      if (index % 7 === 0) edgeLabel = '是'
      else if (index % 7 === 1) edgeLabel = '否'
      else edgeLabel = '继续'
      next = [{ id: `s${String(index + 1)}`, label: edgeLabel }]
    }
    let shape: FlowchartStep['shape']
    if (index === midpoint) shape = 'diamond'
    else if (terminal) shape = 'ellipse'
    else shape = 'box'
    return {
      id: `s${String(index)}`,
      label,
      shape,
      next,
    }
  })
  return buildFlowchartDOT(steps, { figureNumber: 1, fontName, fontPt: 12 })
}

/**
 * Build a cycle-like dense flowchart DOT for force-directed engines.
 * @param nodeCount - Number of nodes.
 * @param fontName - Font family written into the DOT graph.
 * @returns DOT source.
 */
export function forceDirectedDot(nodeCount: number, fontName: string): string {
  const steps: FlowchartStep[] = Array.from({ length: nodeCount }, (_, index) => ({
    id: `n${String(index)}`,
    label: `节点${String(index)}`,
    next: index === nodeCount - 1 ? [`n${String(index - 2)}`, 'n0'] : [`n${String(index + 1)}`],
  }))
  return buildFlowchartDOT(steps, { figureNumber: 1, fontName, fontPt: 12 })
}

/** Dense annotation SVG plus the counts its checks assert. */
export type DenseAnnotationCase = {
  /** Complete SVG document. */
  readonly svg: string
  /** Number of crossing leader pairs. */
  readonly crossingPairs: number
  /** Number of text labels. */
  readonly labelCount: number
  /** Number of closed outlines. */
  readonly outlineCount: number
}

/**
 * Generate an SVG with crossing leaders, text labels, and closed outlines.
 * @param count - Number of leaders, labels, and outlines (even, 2..200).
 * @returns SVG source and expected counts.
 */
export function denseAnnotationCase(count: number): DenseAnnotationCase {
  if (!Number.isInteger(count) || count < 2 || count % 2 !== 0 || count > 200) {
    throw new RangeError(`密集标注数量须为 2..200 的偶数：${String(count)}`)
  }
  const width = 420
  const height = 420
  const leaders: string[] = []
  for (let index = 0; index < count; index += 2) {
    const pair = index / 2
    const x = 10 + (pair % 10) * 16
    const y = 12 + Math.floor(pair / 10) * 12
    leaders.push(
      `<line x1="${String(x)}" y1="${String(y)}" x2="${String(x + 6)}" y2="${String(y + 6)}" stroke-width="0.25" data-dsh-role="leader"/>`,
      `<line x1="${String(x + 6)}" y1="${String(y)}" x2="${String(x)}" y2="${String(y + 6)}" stroke-width="0.25" data-dsh-role="leader"/>`,
    )
  }
  const outlines = Array.from({ length: count }, (_, index) => {
    const cx = 10 + (index % 10) * 12
    const cy = 180 + Math.floor(index / 10) * 10
    const points = [
      `${String(cx)},${String(cy)}`,
      `${String(cx + 8)},${String(cy)}`,
      `${String(cx + 8)},${String(cy + 8)}`,
      `${String(cx)},${String(cy + 8)}`,
    ].join(' ')
    return `<polygon points="${points}" fill="none" stroke="#000000" stroke-width="0.25"/>`
  })
  const labels = Array.from({ length: count }, (_, index) =>
    `<text x="300" y="${String(18 + index * 1.9)}" font-size="3.2" fill="#000000">标号${String(index)}</text>`)
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}mm" height="${String(height)}mm" viewBox="0 0 ${String(width)} ${String(height)}">`,
    ...leaders,
    ...outlines,
    ...labels,
    '</svg>',
  ].join('\n')
  return { svg, crossingPairs: count / 2, labelCount: count, outlineCount: count }
}

/** Closed polygon ring with a precomputed exact area. */
type GeometryRing = {
  readonly points_mm: [number, number][]
  readonly closed: true
  readonly area_mm2: number
}

/** Payload accepted by `readSectionGeometry`. */
export type ComplexGeometryPayload = {
  readonly model: {
    readonly path: string
    readonly solids: number
    readonly bound_box_mm: { readonly min: [number, number, number]; readonly max: [number, number, number] }
  }
  readonly plane: {
    readonly origin: [number, number, number]
    readonly normal: [number, number, number]
    readonly right: [number, number, number]
    readonly down: [number, number, number]
    readonly distance: number
  }
  readonly rings: readonly GeometryRing[]
  readonly slice_face_area_mm2: number | null
}

/** Hatch request accepted by `readHatchGeometry` and the section layout. */
export type ComplexHatchCase = {
  readonly outline: readonly (readonly [number, number])[]
  readonly holes: readonly (readonly (readonly [number, number])[])[]
  readonly segments: readonly {
    readonly from: readonly [number, number]
    readonly to: readonly [number, number]
  }[]
  readonly request: {
    readonly regions: readonly {
      readonly outline: readonly (readonly [number, number])[]
      readonly holes: readonly (readonly (readonly [number, number])[])[]
    }[]
    readonly angleDeg: number
    readonly spacingMm: number
    readonly direction: 'forward'
  }
  readonly payload: {
    readonly pattern: { readonly angle_deg: number; readonly pat_scale: number; readonly pat_name: string }
    regions: { readonly segments_mm: number[][][] }[]
  }
}

/**
 * Generate a circle polygon with `segments` vertices.
 * @param cx - Centre x in millimetres.
 * @param cy - Centre y in millimetres.
 * @param radius - Radius in millimetres.
 * @param segments - Vertex count.
 * @returns Vertices in boundary order.
 */
function circlePoints(cx: number, cy: number, radius: number, segments: number): [number, number][] {
  return Array.from({ length: segments }, (_, index) => {
    const angle = (index / segments) * Math.PI * 2
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)] as [number, number]
  })
}

/**
 * Exact shoelace area of a closed polygon.
 * @param points - Ring vertices.
 * @returns Absolute area in square millimetres.
 */
function polygonAreaMm2(points: readonly (readonly [number, number])[]): number {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index] as readonly [number, number]
    const next = points[(index + 1) % points.length] as readonly [number, number]
    sum += current[0] * next[1] - next[0] * current[1]
  }
  return Math.abs(sum / 2)
}

/**
 * Place circular holes on a deterministic square grid.
 * @param holeCount - Number of holes.
 * @param verticesPerHole - Vertices per hole ring.
 * @param radius - Circle radius in millimetres.
 * @param place - Centre for a column and row within the grid dimensions.
 * @returns Hole rings in row-major order.
 */
function gridHoleRings(
  holeCount: number,
  verticesPerHole: number,
  radius: number,
  place: (col: number, row: number, cols: number, rows: number) => readonly [number, number],
): [number, number][][] {
  const cols = Math.ceil(Math.sqrt(holeCount))
  const rows = Math.ceil(holeCount / cols)
  return Array.from({ length: holeCount }, (_, index) => {
    const [cx, cy] = place(index % cols, Math.floor(index / cols), cols, rows)
    return circlePoints(cx, cy, radius, verticesPerHole)
  })
}

/**
 * Generate one outer plate ring with `holeCount` circular holes for ring classification.
 * @param holeCount - Number of circular holes.
 * @param verticesPerHole - Vertices per hole ring.
 * @returns Geometry payload for `readSectionGeometry`.
 */
export function complexGeometryPayload(holeCount: number, verticesPerHole = HOLE_VERTICES): ComplexGeometryPayload {
  if (!Number.isInteger(holeCount) || holeCount < 1) {
    throw new RangeError(`孔数量至少为 1：${String(holeCount)}`)
  }
  const outer = [[-100, -100], [100, -100], [100, 100], [-100, 100]] as [number, number][]
  const holes = gridHoleRings(holeCount, verticesPerHole, 2, (col, row, cols, rows) => [
    cols === 1 ? 0 : -82 + (col * 164) / (cols - 1),
    rows === 1 ? 0 : -82 + (row * 164) / (rows - 1),
  ])
  const rings: GeometryRing[] = [outer, ...holes].map(points => ({
    points_mm: points.map(point => [point[0], point[1]] as [number, number]),
    closed: true,
    area_mm2: polygonAreaMm2(points),
  }))
  return {
    model: {
      path: 'benchmark-plate.step',
      solids: 1,
      bound_box_mm: { min: [-100, -100, 0], max: [100, 100, 10] },
    },
    plane: {
      origin: [0, 0, 0],
      normal: [0, 0, 1],
      right: [1, 0, 0],
      down: [0, 1, 0],
      distance: 0,
    },
    rings,
    slice_face_area_mm2: null,
  }
}

/**
 * Generate a 100×100 plate with circular holes in the lower half and valid
 * 45-degree hatch segments in the clear upper band.
 * @param holeCount - Number of circular holes.
 * @param verticesPerHole - Vertices per hole ring.
 * @returns Hatch request, payload, and section layout input pieces.
 */
export function complexHatchCase(holeCount: number, verticesPerHole = HOLE_VERTICES): ComplexHatchCase {
  if (!Number.isInteger(holeCount) || holeCount < 1) {
    throw new RangeError(`孔数量至少为 1：${String(holeCount)}`)
  }
  const outline = [[0, 0], [100, 0], [100, 100], [0, 100]] as [number, number][]
  const holes = gridHoleRings(holeCount, verticesPerHole, 1.5, (col, row, cols, rows) => [
    10 + (col * 80) / Math.max(1, cols - 1),
    52 + (row * 40) / Math.max(1, rows - 1),
  ])
  const spacingMm = 2
  const bandBottom = 44
  const segments: { from: readonly [number, number]; to: readonly [number, number] }[] = []
  const step = spacingMm * Math.SQRT2
  const kMin = Math.ceil(-96 / step)
  const kMax = Math.floor((bandBottom - 2) / step)
  for (let k = kMin; k <= kMax; k += 1) {
    const offset = k * step
    const tStart = Math.max(2, 2 - offset)
    const tEnd = Math.min(98, bandBottom - offset)
    if (tEnd - tStart <= 1e-6) continue
    segments.push({
      from: [tStart, tStart + offset],
      to: [tEnd, tEnd + offset],
    })
  }
  const request: ComplexHatchCase['request'] = {
    regions: [{ outline, holes }],
    angleDeg: 45,
    spacingMm,
    direction: 'forward',
  }
  const payload: ComplexHatchCase['payload'] = {
    pattern: { angle_deg: 45, pat_scale: spacingMm, pat_name: 'DSH' },
    regions: [{
      segments_mm: segments.map(segment => [
        [segment.from[0], segment.from[1]],
        [segment.to[0], segment.to[1]],
      ]),
    }],
  }
  return { outline, holes, segments, request, payload }
}

/**
 * Build the section layout input for a complex-hole hatch fixture.
 * @param fixture - Generated hatch fixture.
 * @returns Input accepted by `buildSectionDiagram`.
 */
export function complexHatchLayoutInput(fixture: ComplexHatchCase) {
  return {
    parts: [{
      outline: fixture.outline,
      holes: fixture.holes,
      hatch: { angleDeg: 45, spacingMm: 2 },
      hatchSegments: fixture.segments.map(segment => ({ from: segment.from, to: segment.to })),
    }],
  }
}

/**
 * Generate a plot input whose legend entries wrap across rows.
 * @param entryCount - Number of series/legend entries.
 * @param longLabels - Whether names use a long Chinese phrase.
 * @returns Plot diagram input.
 */
export function chinesePlotInput(entryCount: number, longLabels: boolean): PlotDiagramInput {
  const base = longLabels ? '高温高压反应釜内壁温度变化趋势' : '温度'
  const markers = ['circle', 'square', 'triangle'] as const
  const series = Array.from({ length: entryCount }, (_, index) => ({
    name: `${base}${String(index + 1)}`,
    marker: markers[index % markers.length] as 'circle' | 'square' | 'triangle',
    points: [[0, 20 + index], [10, 40 + index], [20, 60 - index]] as readonly (readonly [number, number])[],
  }))
  return {
    series,
    xLabel: '时间',
    yLabel: '温度',
    xUnit: 's',
    yUnit: '℃',
    showGrid: false,
    tickCount: 4,
    widthMm: 120,
    heightMm: longLabels ? 260 : 80,
  }
}

/**
 * Generate an SVG with one text element per string for an Inkscape ink-box query.
 * @param fontFamily - Font family name resolved on the host.
 * @param fontSizeMm - Font size in millimetres.
 * @returns SVG document whose text ids are `t0`, `t1`, and so on.
 */
export function fontMetricSvg(fontFamily: string, fontSizeMm = FONT_SIZE_MM): string {
  const rowGap = 10
  const height = 20 + FONT_METRIC_STRINGS.length * rowGap
  const rows = FONT_METRIC_STRINGS.map((value, index) =>
    `<text id="t${String(index)}" x="10" y="${String(20 + index * rowGap)}" font-size="${String(fontSizeMm)}" font-family="${fontFamily}">${value}</text>`)
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="${String(height)}mm" viewBox="0 0 200 ${String(height)}">`,
    ...rows,
    '</svg>',
  ].join('\n')
}

/**
 * Parse Inkscape `--query-all` output and convert the text boxes from CSS pixels to millimetres.
 * @param output - Raw `--query-all` stdout.
 * @returns Width and height per object id, in millimetres.
 */
export function parseInkscapeQueryWidthsMm(output: string): Map<string, { readonly widthMm: number; readonly heightMm: number }> {
  const widths = new Map<string, { readonly widthMm: number; readonly heightMm: number }>()
  const pxToMm = 25.4 / 96
  for (const line of output.trim().split('\n')) {
    if (line === '') continue
    const parts = line.split(',')
    if (parts.length < 5) continue
    const id = parts[0] as string
    const width = Number(parts[3])
    const height = Number(parts[4])
    if (!Number.isFinite(width) || !Number.isFinite(height)) continue
    widths.set(id, { widthMm: width * pxToMm, heightMm: height * pxToMm })
  }
  return widths
}

/**
 * Parse SVG root `width` and `height` into CSS pixels at 96 dpi.
 * @param svg - SVG source text.
 * @returns Pixel dimensions; only `px`, `pt`, `mm`, `cm`, and unitless values are accepted.
 */
export function svgPixelSize(svg: string): { readonly widthPx: number; readonly heightPx: number } {
  const openTag = /<svg\b[^>]*>/i.exec(svg)
  if (openTag === null) throw new Error('SVG 缺少根元素')
  const trait = (name: string): number => {
    const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`, 'i').exec(openTag[0])
    if (match === null) throw new Error(`SVG 根元素缺少 ${name}`)
    const length = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(match[1] as string)
    if (length === null) throw new Error(`SVG ${name} 无法换算：${match[1]}`)
    const value = Number(length[1])
    const unit = (length[2] as string).toLowerCase()
    let factor: number | undefined
    if (unit === '' || unit === 'px') factor = 1
    else if (unit === 'pt') factor = 96 / 72
    else if (unit === 'pc') factor = 16
    else if (unit === 'in') factor = 96
    else if (unit === 'mm') factor = 96 / 25.4
    else if (unit === 'cm') factor = 96 / 2.54
    else factor = undefined
    if (factor === undefined) throw new Error(`SVG ${name} 单位不受支持：${unit}`)
    return Math.ceil(value * factor)
  }
  return { widthPx: trait('width'), heightPx: trait('height') }
}

/** CRC-32 table-free helper for generated PNG chunks. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Build one PNG chunk: length, type, data, and CRC. */
function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([length, typeBuffer, data, checksum])
}

/**
 * Generate a deterministic solid-colour RGB PNG with a distinct first column.
 * @param width - Pixel width.
 * @param height - Pixel height.
 * @param shade - Red-channel value for the first column (0..255), making each figure byte-distinct.
 * @returns PNG bytes.
 */
export function solidPng(width: number, height: number, shade: number): Buffer {
  const row = Buffer.alloc(1 + width * 3, 255)
  row[0] = 0
  row[1] = shade % 256
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
