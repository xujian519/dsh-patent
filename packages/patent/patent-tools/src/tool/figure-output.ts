/**
 * 附图生成工具的结果组装：把构建结果还原成标号表、组件与连接清单、「图N是…；
 * 图中：…」附图说明，渲染成模型可见文本，投影为附图索引条目，并把索引写入
 * （含失败降级）收成两个生成工具共用的一步。
 * @module @deepseek-ai/dsh-patent-tools/tool/figure-output
 */

import { relative, resolve } from 'node:path'
import { sanitizeId } from '../figure/dot-builder.ts'
import type { DotEngine, DotFormat, HierarchyNode } from '../figure/dot-builder.ts'
import { figureDescription as buildFigureDescription } from '../figure/figure-description.ts'
import type { FigureIndexEntry } from '../figure/index-store.ts'
import type { FigureNumeralItem, NumeralMergeConflict } from '../figure/numeral-store.ts'
import type { FigureAnalysisResult, FigureComponent, FigureConnection, FigureType } from './analyze-patent-figure.ts'
import { FIGURE_GENERATOR_MODEL_USED, figureViewName, singleLine } from './figure-input.ts'
import type { GeneratePatentFigureOutput, StructuralFigureInput } from './figure-input.ts'
import { warningSection } from './internal/tool-output.ts'

/**
 * 把本次出图的标号合并进作用域标号表。
 *
 * 只登记声明了作用域的调用；写入失败不阻断已完成的生成，转为警告——图已落盘，
 * 失败的是登记，跨图续号会因此不完整。表内已有不同标号时保留旧号并告警，调用方
 * 可用显式 `numerals` 表达改号意图。
 * @param upsertNumerals - 合并写入端口；缺省时不登记（宿主未接线）。
 * @param scope - 标号作用域（`figure_family`）；缺省时不登记。
 * @param output - 本次输出：标号清单与警告去处。
 */
export async function registerFigureNumerals(
  upsertNumerals: ((scope: string, items: readonly FigureNumeralItem[]) => Promise<NumeralMergeConflict[]>) | undefined,
  scope: string | undefined,
  output: {
    /** 本次输出的标号清单。 */
    numeralMap: readonly { componentId: string; label: string; numeral: string }[]
    /** 追加警告的去处。 */
    warnings: string[]
  },
): Promise<void> {
  if (upsertNumerals === undefined || scope === undefined) return
  const incoming: FigureNumeralItem[] = output.numeralMap.map(item => ({
    componentId: item.componentId,
    label: item.label,
    numeral: item.numeral,
  }))
  try {
    const conflicts = await upsertNumerals(scope, incoming)
    for (const conflict of conflicts) {
      output.warnings.push(conflict.kept === conflict.dropped
        ? `标号 ${conflict.dropped} 已属于附图标记表 ${scope} 中的其他部件，部件 ${conflict.componentId} 本次未登记该号`
        : `标号 ${conflict.componentId} 在附图标记表 ${scope} 中已是 ${conflict.kept}，本次 ${conflict.dropped} 未登记`)
    }
  } catch (error) {
    output.warnings.push(`附图标记表写入失败：${error instanceof Error ? error.message : String(error)}；本次标号未登记，跨图续号可能不完整`)
  }
}

/**
 * 构造索引用 analysis（确定性生成：组件/连接由输入还原，置信度 1）。
 * @param output - 已组装的本图输出。
 * @param style - 本次色彩策略，记入整体描述。
 * @param figureFamily - 发明家族标识，写入条目供跨图续号检索。
 * @returns 与 analyze_patent_figure 输出同构的分析结果。
 */
export function indexAnalysis(
  output: GeneratePatentFigureOutput,
  style: 'grayscale' | 'semantic',
  figureFamily?: string,
): FigureAnalysisResult {
  return {
    imagePath: output.path,
    figureNumber: output.figureNumber,
    figureType: output.figureType,
    overallDescription: `由 generate_patent_figure 生成（${style}）。${output.numeralMap.map(m => `${m.numeral}-${m.label}`).join('，')}`,
    components: output.components,
    connections: output.connections,
    figureDescription: output.figureDescription,
    confidence: 1,
    warnings: output.warnings,
    usable: output.components.length > 0,
    modelUsed: FIGURE_GENERATOR_MODEL_USED,
    drawingStatus: 'drawn',
    ...(figureFamily === undefined ? {} : { figureFamily }),
  }
}

/**
 * 写一条附图索引：写入失败降级为警告、不阻断结果返回，并把原因留在模型可见的
 * warnings 里——索引缺失会使 search_patent_figure 漏检、figure_family 续号漏号。
 * @param args - upsert 依赖、已渲染图片路径、该图分析结果、警告收集器、失败标注前缀。
 * @returns 是否写入成功。
 */
export async function upsertFigureIndex(args: {
  upsertIndex: (entry: FigureIndexEntry) => Promise<void>
  imagePath: string
  analysis: FigureAnalysisResult
  warnings: string[]
  label: string
  /** 当前案卷目录；给出时记入条目，供检索按案过滤。 */
  caseDir?: string
}): Promise<boolean> {
  try {
    await args.upsertIndex({
      imagePath: args.imagePath,
      analyzedAt: new Date().toISOString(),
      analysis: args.analysis,
      ...(args.caseDir === undefined ? {} : { caseDir: args.caseDir }),
    })
    return true
  } catch (error) {
    args.warnings.push(`${args.label}附图索引写入失败（不阻断）：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/**
 * 简单文本渲染：标号表 + 附图说明 + 落版信息 + 路径。
 * @param value - 工具输出。
 * @returns 模型可见的文本内容块。
 */
export function renderGenerateFigureResult(value: GeneratePatentFigureOutput): { type: 'text'; text: string }[] {
  const pathLabel = value.panels === undefined
    ? value.path
    : value.panels.map(p => p.path).join('、')
  const absoluteLabel = value.panels === undefined
    ? value.absolutePath
    : value.panels.map(p => p.absolutePath).join('、')
  const layout = value.layout
  const lines = [
    `已生成专利附图（图${value.figureNumber}，${value.format}）：${pathLabel}`,
    `绝对路径（输出目录可能不在工作区内，按此路径定位文件）：${absoluteLabel}`,
    '',
    value.figureDescription,
    ...(layout === undefined
      ? []
      : [
        '',
        `## 落版（${layout.office}）`,
        `- 缩放 ${layout.pageScale}，图形 ${layout.placedWidthMm}×${layout.placedHeightMm} 毫米`,
        ...(layout.charHeightMm === undefined ? [] : [`- 字高 ${layout.charHeightMm} 毫米（缩小至三分之二后 ${layout.reducedCharHeightMm} 毫米）`]),
        ...(layout.caption === undefined ? [] : [`- 图号 ${layout.caption}`]),
      ]),
    '',
    '## 参考标号',
    ...value.numeralMap.map(m => `- ${m.numeral} ${m.label}`),
    ...(value.figureInputPath === undefined
      ? []
      : ['', `正式 artifact 输入：${value.figureInputPath}（交给 build_pdir_figure_artifact）`]),
    ...(value.panels === undefined || value.panels.every(panel => panel.figureInputPath === undefined)
      ? []
      : ['', ...value.panels.flatMap(panel => panel.figureInputPath === undefined
        ? []
        : [`面板 ${panel.suffix} 正式 artifact 输入：${panel.figureInputPath}（交给 build_pdir_figure_artifact）`])]),
    ...warningSection(value.warnings),
  ]
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * 组装输出：组件/连接/标号表/附图说明（raw_dot 与 template 无结构化还原数据）。
 * @param input - 已归一的单图结构化输入。
 * @param params - 工作目录、产物路径、图号、格式、引擎与标号映射。
 * @returns 本图输出；`layout` 与 `indexed` 由调用方补齐。
 */
export function buildOutput(
  input: StructuralFigureInput,
  params: {
    cwd: string
    outcomePath: string
    figureNumber: number
    format: DotFormat
    engine: DotEngine
    figureType: FigureType
    numeralBy: Map<string, string>
    /** 面板后缀（panels 模式；进入「图N<suffix>」句式）。 */
    suffix?: string
    /** 视图名；省略或空白时附图说明仍用图型中文名。 */
    viewName?: string
  },
): GeneratePatentFigureOutput {
  const { cwd, outcomePath, figureNumber, format, engine, figureType } = params
  const path = relative(cwd, outcomePath)
  const absolutePath = resolve(cwd, outcomePath)
  const numeralMap: GeneratePatentFigureOutput['numeralMap'] = []
  const components: FigureComponent[] = []
  const warnings: string[] = []
  const descriptor = (rawId: string, label: string): void => {
    const id = sanitizeId(rawId)
    /* v8 ignore start -- every structured component receives a numeral from the shared assignment; the empty branch is unreachable */
    const numeral = params.numeralBy.get(id) ?? ''
    if (numeral === '') {
      warnings.push(`组件 ${label} 未获得标号（raw_dot/template 无结构还原数据）`)
      return
    }
    /* v8 ignore stop */
    numeralMap.push({ componentId: id, label: singleLine(label), numeral, figure: figureNumber })
    components.push({ refNumber: numeral, name: singleLine(label), kind: 'unknown', description: singleLine(label) })
  }

  // 连接按输入还原（source/target 转标号；raw_dot 与 template 无结构数据）。
  const connections: FigureConnection[] = []
  for (const step of input.steps) {
    descriptor(step.id, step.label)
  }
  for (const state of input.states) {
    // initial 伪状态无文字标签，不进入标号表（与 collectComponents 同规则）。
    if (state.label.trim() !== '') descriptor(state.id, state.label)
  }
  for (const block of input.blocks) {
    descriptor(block.id, block.label)
  }
  const walk = (node: HierarchyNode): void => {
    descriptor(node.id, node.label)
    /* v8 ignore start -- normalized trees always carry arrays; ?? guards only the standalone callers */
    for (const child of node.children ?? []) walk(child)
    /* v8 ignore stop */
  }
  for (const root of input.tree) walk(root)
  for (const conn of input.connections) {
    /* v8 ignore start -- build validation guarantees from/to carry numerals; the skip branch is unreachable */
    const source = params.numeralBy.get(sanitizeId(conn.from))
    const target = params.numeralBy.get(sanitizeId(conn.to))
    if (source === undefined || target === undefined) continue
    /* v8 ignore stop */
    connections.push({
      source,
      target,
      kind: conn.kind ?? 'data_flow',
      description: conn.label === undefined ? '' : singleLine(conn.label),
    })
  }

  const description = buildFigureDescription({
    figureNumber,
    figureTypeName: figureViewName(figureType, params.viewName),
    inventionName: input.invention_name,
    ...(params.suffix === undefined ? {} : { suffix: params.suffix }),
    numerals: numeralMap,
  })

  const result: GeneratePatentFigureOutput = {
    path,
    absolutePath,
    format,
    engine,
    figureNumber,
    figureType,
    figureDescription: description,
    numeralMap,
    components,
    connections,
    warnings,
    indexed: false,
  }
  return result
}
