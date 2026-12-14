/**
 * 附图分析索引（持久化）。
 *
 * 附图分析结果（FigureAnalysisResult）以 JSON 文件形式落盘（默认
 * `.sati/figures-index.json`，工作区根目录下），供 search_patent_figure
 * 检索。写入走原子写 + 进程内串行化（见 internal/index-store）。类型与
 * FigureAnalysisResult 同源于 analyze-patent-figure；本模块不依赖工具层。
 * @module @deepseek-ai/dsh-patent-tools/figure/index-store
 */

import { createIndexStore } from '../internal/index-store.ts'
import type { FigureAnalysisResult } from '../tool/analyze-patent-figure.ts'

/** 索引文件版本（结构不兼容时升版，旧文件按空索引处理）。 */
export const FIGURE_INDEX_VERSION = 1 as const

/** 索引文件默认位置（工作区根相对路径，与 Sati 一致）。 */
export const DEFAULT_FIGURE_INDEX_RELATIVE_PATH = '.sati/figures-index.json'

/** 索引条目：一张已分析附图。 */
export type FigureIndexEntry = {
  /** 附图图片路径（工作区相对路径，与 FigureAnalysisResult.imagePath 一致）。 */
  imagePath: string
  /** 分析时间（ISO 8601）。 */
  analyzedAt: string
  /** 附图分析结果。 */
  analysis: FigureAnalysisResult
  /**
   * 产出该条目时所在案卷目录（绝对路径）；旧条目与案卷外分析缺席。
   * `search_patent_figure` 只返回与当前案卷一致的条目。
   */
  caseDir?: string
}

/** 索引加载结果：条目列表 + 非致命异常提示。 */
export type LoadFigureIndexResult = {
  entries: FigureIndexEntry[]
  /** 非致命异常提示（文件损坏/版本不兼容/无效条目被忽略），无则省略。 */
  warning?: string
}

/**
 * 嵌套组件条目：跨图续号（按 `name` 查标号）与检索都直接读这些字段。
 * 元素为 null 或缺字段时不能等到消费方 `.map` 才抛裸 TypeError。
 * @param value - 磁盘 JSON 里的一个组件元素。
 * @returns 形状符合 {@link FigureAnalysisResult} 的组件。
 */
function isIndexComponent(value: unknown): value is FigureAnalysisResult['components'][number] {
  if (typeof value !== 'object' || value === null) return false
  const component = value as Record<string, unknown>
  return typeof component.refNumber === 'string'
    && typeof component.name === 'string'
    && typeof component.kind === 'string'
    && typeof component.description === 'string'
}

/**
 * 嵌套连接条目：字段形状与组件同理。
 * @param value - 磁盘 JSON 里的一个连接元素。
 * @returns 形状符合 {@link FigureAnalysisResult} 的连接。
 */
function isIndexConnection(value: unknown): value is FigureAnalysisResult['connections'][number] {
  if (typeof value !== 'object' || value === null) return false
  const connection = value as Record<string, unknown>
  return typeof connection.source === 'string'
    && typeof connection.target === 'string'
    && typeof connection.kind === 'string'
    && typeof connection.description === 'string'
}

function isFigureIndexEntry(value: unknown): value is FigureIndexEntry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<FigureIndexEntry>
  // 校验对象来自磁盘 JSON：analysis 显式含 null，使运行时空值检查保持有效（TS 对纯对象类型会窄化掉 null）。
  const analysis = entry.analysis as Partial<FigureAnalysisResult> | null | undefined
  return (
    typeof entry.imagePath === 'string' &&
    typeof entry.analyzedAt === 'string' &&
    (entry.caseDir === undefined || typeof entry.caseDir === 'string') &&
    typeof analysis === 'object' &&
    analysis !== null &&
    typeof analysis.figureNumber === 'number' &&
    typeof analysis.figureType === 'string' &&
    // 数组字段必须为数组，元素也必须符合结构：否则下游检索（components.map 等）会以裸 TypeError 崩溃
    Array.isArray(analysis.components) &&
    analysis.components.every(isIndexComponent) &&
    Array.isArray(analysis.connections) &&
    analysis.connections.every(isIndexConnection) &&
    Array.isArray(analysis.warnings) &&
    // figureFamily 可缺省（旧条目）；存在时必须为字符串，否则跨图续号按名称匹配会拿到非字符串键
    (analysis.figureFamily === undefined || typeof analysis.figureFamily === 'string') &&
    // drawingStatus 取自磁盘 JSON：静态类型只声明两个字面量，运行时要挡住其它字符串
    (analysis.drawingStatus === undefined || ['proposal', 'drawn'].includes(analysis.drawingStatus))
  )
}

/** 附图索引存储实例（集成器接线 analyze 写入 + search 读取）。 */
export const figureIndexStore = createIndexStore<FigureIndexEntry>({
  version: FIGURE_INDEX_VERSION,
  validateEntry: isFigureIndexEntry,
  // 案卷也参与唯一键：不同案卷可能生成同名附图路径，只按 imagePath 判重会让后写入的案卷覆盖前一个。
  entryKey: entry => `${entry.caseDir ?? ''}\n${entry.imagePath}`,
  compare: (a, b) =>
    a.analysis.figureNumber - b.analysis.figureNumber
    || a.imagePath.localeCompare(b.imagePath)
    || (a.caseDir ?? '').localeCompare(b.caseDir ?? ''),
  kindLabel: '附图',
})
