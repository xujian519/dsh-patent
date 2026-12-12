/**
 * 附图生成的共享运行参数与标号分配。
 *
 * 单图与多面板两条路径都从同一个 `FigureContext` 读取依赖、输出目录、格式、
 * 引擎、色彩策略与取消信号；标号分配也共用一条报错路径，避免两条路径对显式
 * 标号冲突给出不同的错误。
 * @module @deepseek-ai/dsh-patent-tools/tool/figure-run
 */

import { PatentToolError } from '../error.ts'
import { DotBuildError, assignNumerals } from '../figure/dot-builder.ts'
import type { DotEngine, DotFormat, NumeralAssignment } from '../figure/dot-builder.ts'
import { NumeralAllocationError } from '../figure/numeral-store.ts'
import { resolveDrawingStyle, StyleError } from '../figure/style.ts'
import { styleErrorToolError } from '../figure/style-io.ts'
import { resolveDrawingType } from '../figure/registry.ts'
import type { ResolvedStyle } from '../figure/drawing-style.ts'
import type { GeneratePatentFigureDeps } from './figure-input.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'

/** 一次生成调用的运行参数：输出目录基准、格式、引擎、色彩策略与取消信号。 */
export type FigureContext = {
  deps: GeneratePatentFigureDeps
  cwd: string
  format: DotFormat
  engine: DotEngine
  style: 'grayscale' | 'semantic'
  signal: AbortSignal
  /** 本次调用解析后的目标法域；undefined 表示不落版。 */
  targetOffice?: TargetOffice
  /** 体例解析使用的法域；不落版时取部署默认或 cnipa。 */
  styleOffice: TargetOffice
}

/** 工具层解析体例的端口；部署注入所级与案级体例读取，缺省用内置基线。 */
export type FigureStyleResolver = (request: {
  readonly office: TargetOffice
  readonly typeId: DrawingTypeId
}) => Promise<ResolvedStyle>

/**
 * 按图型解析本次出图的体例。
 * @param context - 本次生成调用的运行参数。
 * @param figureType - 工具输入的图型名或规范 id。
 * @returns 解析后的体例。
 * @throws PatentToolError 图型没有登记或体例文件解析失败时。
 */
export async function resolveFigureStyle(
  context: FigureContext,
  figureType: string,
): Promise<ResolvedStyle> {
  const resolved = resolveDrawingType(figureType)
  if (!resolved.ok) {
    throw new PatentToolError('invalid_tool_input', `图型没有登记：${figureType}`, { tool: 'generate_patent_figure' })
  }
  const request = { office: context.styleOffice, typeId: resolved.type.id }
  try {
    return context.deps.resolveStyle === undefined
      ? resolveDrawingStyle(request)
      : await context.deps.resolveStyle(request)
  } catch (error) {
    if (error instanceof StyleError) throw styleErrorToolError(error, 'generate_patent_figure')
    throw error
  }
}

/** 毫米 → pt（1pt = 25.4/72 毫米）：图面字号以毫米表述，DOT 与落版核算用 pt。 */
const MM_PER_PT = 25.4 / 72

/**
 * 部署图面字号（毫米）换算成 DOT 的 pt 值；未配置时 undefined（DOT 保持历史默认）。
 * @param figureFontMm - 部署配置的图面字号（毫米）。
 * @returns DOT 的 fontsize（pt）；未配置时 undefined。
 */
export function resolveFontPt(figureFontMm: number | undefined): number | undefined {
  return figureFontMm === undefined ? undefined : Math.round((figureFontMm / MM_PER_PT) * 100) / 100
}

/**
 * 校验图号为正整数：图号决定标号系列起点与产物文件名，非法值不能留到落版或文件命名。
 * @param figureNumber - 工具输入里的 `figure_number`；缺省为 1。
 * @returns 校验后的图号。
 * @throws PatentToolError('invalid_tool_input') 不是正整数时。
 */
export function resolveFigureNumber(figureNumber: number | undefined): number {
  const value = figureNumber ?? 1
  if (!Number.isInteger(value) || value < 1) {
    throw new PatentToolError('invalid_tool_input', `figure_number 必须是正整数，收到 ${String(value)}`, { tool: 'generate_patent_figure' })
  }
  return value
}

/**
 * 分配标号系列。显式标号重复、系列起止非法都在这里译成 invalid_tool_input：
 * 单图与多面板两条路径共用同一条分配与报错路径。
 * @param args - ids in figure order, the figure number, explicit numerals, and optional start/step/reserved.
 * @returns the assignments in id order; empty when the figure has no components.
 * @throws PatentToolError when the series bounds or an explicit numeral is invalid.
 */
export function assignFigureNumerals(args: {
  ids: readonly string[]
  figureNumber: number
  explicit: Record<string, string>
  numeralStart?: number | undefined
  numeralStep?: number | undefined
  reserved?: readonly string[] | undefined
}): NumeralAssignment[] {
  if (args.ids.length === 0) return []
  try {
    return assignNumerals(args.ids, {
      figureNumber: args.figureNumber,
      ...(args.numeralStart === undefined ? {} : { start: args.numeralStart }),
      ...(args.numeralStep === undefined ? {} : { step: args.numeralStep }),
      explicit: args.explicit,
      ...(args.reserved === undefined || args.reserved.length === 0 ? {} : { reserved: args.reserved }),
    })
  } catch (error) {
    /* v8 ignore start -- assignNumerals only throws DotBuildError; keep the rethrow loud for invariant drift */
    if (error instanceof DotBuildError) {
      throw new PatentToolError('invalid_tool_input', `标号分配失败：${error.message}`, { tool: 'generate_patent_figure' })
    }
    throw error
    /* v8 ignore stop */
  }
}

/**
 * 分配本图标号：宿主注入原子分配端口时先跨进程提交再渲染，否则退回进程内分配。
 *
 * 原子路径使用锁内提交的标号出图，渲染前的旧种子不再直接进入图面；加锁失败或
 * 显式标号冲突都让本次生成失败，不以警告代替一致性。
 * @param args - 生成依赖、作用域、组件、图号、显式标号与家族种子。
 * @returns 按组件顺序的标号分配。
 * @throws PatentToolError 标号冲突为 `invalid_tool_input`；加锁或存储失败为 `tool_execution_failed`。
 */
export async function allocateFigureNumerals(args: {
  deps: GeneratePatentFigureDeps
  scope: string | undefined
  components: readonly { id: string; label: string }[]
  figureNumber: number
  explicit: Record<string, string>
  preferred: Record<string, string>
  numeralStart?: number | undefined
  numeralStep?: number | undefined
  reserved?: readonly string[] | undefined
}): Promise<NumeralAssignment[]> {
  const { deps, scope, components } = args
  if (scope === undefined || deps.allocateNumerals === undefined) {
    return assignFigureNumerals({
      ids: components.map(component => component.id),
      figureNumber: args.figureNumber,
      explicit: { ...args.preferred, ...args.explicit },
      numeralStart: args.numeralStart,
      numeralStep: args.numeralStep,
      reserved: args.reserved,
    })
  }
  try {
    const allocation = await deps.allocateNumerals(
      scope,
      components.map((component) => {
        const explicit = args.explicit[component.id]
        return {
          componentId: component.id,
          label: component.label,
          ...(explicit === undefined ? {} : { explicit }),
        }
      }),
      {
        figureNumber: args.figureNumber,
        ...(args.numeralStart === undefined ? {} : { numeralStart: args.numeralStart }),
        ...(args.numeralStep === undefined ? {} : { numeralStep: args.numeralStep }),
        preferred: args.preferred,
        ...(args.reserved === undefined ? {} : { reserved: args.reserved }),
      },
    )
    return [...allocation.assignments]
  } catch (error) {
    if (error instanceof NumeralAllocationError || error instanceof DotBuildError) {
      throw new PatentToolError('invalid_tool_input', `标号分配失败：${error.message}`, { tool: 'generate_patent_figure' })
    }
    throw new PatentToolError(
      'tool_execution_failed',
      `附图标记表加锁或分配失败：${error instanceof Error ? error.message : String(error)}；本次未生成附图`,
      { tool: 'generate_patent_figure' },
    )
  }
}
