/**
 * CAD 部件映射核对：把绑定/解析/图中标号事实转成统一 `FigureFinding` 与四态报告。
 *
 * 无映射输入返回 `not_applicable`；有映射时使用 `aggregateFigureStatus` 聚合，
 * 不把“没有 finding”直接当作通过。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-binding-checks
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  CadBindingTable,
  FigureCheckReport,
  FigureFinding,
} from '@deepseek-ai/dsh-patent-core'
import type { CadMappingResolution } from './pdir/cad-mapping-resolver.ts'

/** 图中一个部件的标号事实。 */
export type CadBindingCheckComponent = {
  readonly componentId: string
  readonly numeral?: string
  readonly name?: string
}

/** 已求出的逐视图锚点可见性事实。 */
export type CadBindingCheckAnchor = {
  readonly componentId: string
  readonly view: string
  readonly visibility: 'visible' | 'occluded' | 'not_assessed'
}

/** 一次映射核对输入。 */
export type CadBindingCheckInput = {
  /** 图号，用于 finding 定位。 */
  readonly figureNumber: number
  /** 不可变映射表；与 resolution 同缺时检查不适用。 */
  readonly table?: CadBindingTable
  /** 独立解析快照。 */
  readonly resolution?: CadMappingResolution
  /** 图中组件及其标号。 */
  readonly components?: readonly CadBindingCheckComponent[]
  /** 本图声明必须映射的部件；缺省取 components 全部。 */
  readonly requiredComponentIds?: readonly string[]
  /** 逐视图锚点结论；缺省时不核对可见性。 */
  readonly anchors?: readonly CadBindingCheckAnchor[]
}

function finding(
  check: string,
  severity: FigureFinding['severity'],
  message: string,
  figureNumber: number,
  locator: Omit<NonNullable<FigureFinding['locator']>, 'figureNumber'> = {},
): FigureFinding {
  return { check, severity, message, locator: { figureNumber, ...locator } }
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    groups.set(id, [...(groups.get(id) ?? []), item])
  }
  return groups
}

/**
 * 核对绑定冲突、必需部件映射、标号共用与逐视图锚点结论。
 * @param input - 映射、解析、图组件、必需清单与锚点事实。
 * @returns 统一四态检查报告。
 */
export function checkCadBindings(input: CadBindingCheckInput): FigureCheckReport {
  if (input.table === undefined && input.resolution === undefined) {
    return {
      status: 'not_applicable',
      findings: [],
      assessmentIssues: [],
      summary: '未提供 CAD 部件映射，本检查不适用。',
    }
  }
  const findings: FigureFinding[] = []
  const tableRows = input.table?.rows ?? []
  const resolutionRows = input.resolution?.rows ?? []

  const tableGroups = groupBy(tableRows, row => row.componentId)
  const resolutionGroups = groupBy(resolutionRows, row => row.componentId)
  for (const [componentId, rows] of [...tableGroups, ...resolutionGroups]) {
    const distinct = new Set(rows.map(row => `${row.providerId}\u0000${row.cadObject}`))
    if (distinct.size > 1) {
      findings.push(finding(
        'binding-conflict',
        'blocking',
        `部件 ${componentId} 绑定到多个互斥 CAD 对象：${[...distinct].map(value => value.split('\u0000')[1]).join('、')}`,
        input.figureNumber,
      ))
    }
  }
  for (const row of tableRows) {
    for (const resolved of resolutionGroups.get(row.componentId) ?? []) {
      if (resolved.providerId !== row.providerId || resolved.cadObject !== row.cadObject) {
        findings.push(finding(
          'binding-conflict',
          'blocking',
          `部件 ${row.componentId} 的映射表与解析快照指向不同 CAD 对象或提供方`,
          input.figureNumber,
        ))
      }
    }
  }

  const components = input.components ?? []
  const required = input.requiredComponentIds ?? components.map(component => component.componentId)
  for (const componentId of required) {
    const tableRow = tableGroups.get(componentId)?.[0]
    const resolved = resolutionGroups.get(componentId)?.[0]
    if (tableRow === undefined) {
      findings.push(finding(
        'required-component-unmapped',
        'blocking',
        `必需部件 ${componentId} 没有 CAD 映射`,
        input.figureNumber,
      ))
    } else if (resolved === undefined) {
      findings.push(finding(
        'required-component-unmapped',
        'blocking',
        `必需部件 ${componentId} 尚未独立解析为不可变快照`,
        input.figureNumber,
      ))
    } else if (resolved.status !== 'resolved') {
      findings.push(finding(
        'required-component-unmapped',
        'blocking',
        `必需部件 ${componentId} 的映射解析状态为 ${resolved.status}`,
        input.figureNumber,
      ))
    }
  }

  for (const [numeral, members] of groupBy(
    components.filter((component): component is CadBindingCheckComponent & { numeral: string } =>
      component.numeral !== undefined && component.numeral.trim() !== ''),
    component => component.numeral.trim(),
  )) {
    if (members.length > 1) {
      findings.push(finding(
        'numeral-shared-by-unmapped-parts',
        'blocking',
        `一图内多个部件共用标号 ${numeral}：${members.map(component => component.componentId).join('、')}`,
        input.figureNumber,
        { numeral },
      ))
    }
  }

  if (input.anchors !== undefined) {
    const anchorsByComponent = groupBy(input.anchors, anchor => anchor.componentId)
    for (const [componentId, anchors] of anchorsByComponent) {
      const visible = anchors.filter(anchor => anchor.visibility === 'visible')
      const occluded = anchors.filter(anchor => anchor.visibility === 'occluded')
      const notAssessed = anchors.filter(anchor => anchor.visibility === 'not_assessed')
      if (notAssessed.length > 0) {
        findings.push(finding(
          'anchor-not-assessed',
          'manual',
          `部件 ${componentId} 在视图 ${notAssessed.map(anchor => anchor.view).join('、')} 的锚点可见性未评估`,
          input.figureNumber,
        ))
      }
      if (anchors.length > 0 && visible.length === 0 && occluded.length > 0 && notAssessed.length === 0) {
        findings.push(finding(
          'anchor-not-assessed',
          'blocking',
          `必需部件 ${componentId} 在所有指定视图均被遮挡，没有得到可见锚点`,
          input.figureNumber,
        ))
      } else if (occluded.length > 0 && visible.length > 0) {
        findings.push(finding(
          'anchor-not-assessed',
          'advisory',
          `部件 ${componentId} 在视图 ${occluded.map(anchor => anchor.view).join('、')} 被遮挡，已由其他视图的可见锚点覆盖`,
          input.figureNumber,
        ))
      }
    }
  }

  const status = aggregateFigureStatus([{ check: 'cad-binding-check', status: 'passed' }], findings)
  const blocking = findings.filter(item => item.severity === 'blocking').length
  const manual = findings.filter(item => item.severity === 'manual').length
  const advisory = findings.filter(item => item.severity === 'advisory').length
  return {
    status,
    findings,
    assessmentIssues: [],
    summary: `CAD 部件映射核对：${status}（阻断 ${String(blocking)}，人工 ${String(manual)}，提示 ${String(advisory)}）。`,
  }
}
