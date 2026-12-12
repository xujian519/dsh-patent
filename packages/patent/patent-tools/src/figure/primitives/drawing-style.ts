/**
 * 体例（DrawingStyle）的纯类型契约。
 *
 * 体例是版本化的数据，不是散落在各渲染器里的常量：解析顺序为内置法域基线 →
 * 图型默认 → 所级基准 → 案级白名单覆盖，逐层深合并。本模块只声明字段，
 * 路径解析、继承校验与摘要计算在执行层；解析后的数值与摘要进入 artifact。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/drawing-style
 */

import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import type { TargetOffice } from '../office-profile.ts'

/** 端子样式；机械剖视/装配/结构默认实心圆点，薄壁与涂黑件用箭头，其余图型不画端子。 */
export type TerminalStyle = 'none' | 'dot' | 'arrow'

/** 端子几何尺寸（毫米）；进入体例摘要，端子尺寸变更使旧证据失效。 */
export type TerminalMetrics = {
  readonly dotDiameterMm: number
  readonly arrowLengthMm: number
  readonly arrowWidthMm: number
}

/** 端子几何的冻结缺省：圆点直径 1.0、箭头长 3.0、宽 1.0 毫米。 */
export const DEFAULT_TERMINAL_METRICS: TerminalMetrics = {
  dotDiameterMm: 1,
  arrowLengthMm: 3,
  arrowWidthMm: 1,
}

/** 逐图型端子规则；`default` 必填，薄壁与涂黑件可选。 */
export type TerminalRule = {
  readonly default: TerminalStyle
  /** 材料区域厚度不超过 `thinWallMaxMm` 时使用的端子。 */
  readonly thinWall?: TerminalStyle
  /** 材料区域被涂黑时使用的端子。 */
  readonly blackened?: TerminalStyle
  /** 薄壁判定阈值（毫米）。 */
  readonly thinWallMaxMm?: number
}

/** 引线折线策略；`single` 允许一条引线最多一个折点（L3：指向段后接水平收尾段），`none` 保持直线候选。 */
export type LeaderBendStrategy = 'none' | 'single'

/** 引线基准线策略；`column` 把同组标号对齐到一条共享基准线（左右竖直、上下水平），需要 `bend: 'single'`。 */
export type LeaderBaselineStrategy = 'none' | 'column'

/** 一套版本化体例；`office` 在继承链中必须一致。 */
export type DrawingStyle = {
  readonly id: string
  readonly version: number
  /** 基准图或规范条文出处。 */
  readonly basis: string
  /** 继承的上游体例；内置基线不设。 */
  readonly extends?: { readonly id: string; readonly version: number }
  readonly office: TargetOffice
  readonly lineWidthsMm: {
    readonly outline: number
    readonly thin: number
    readonly medium: number
  }
  readonly fonts: {
    readonly bodyMm: number
    readonly numeralMm: number
    readonly captionMm: number
    readonly viewNameMm: number
    readonly family: string
  }
  readonly hatch: {
    readonly angleDeg: number
    readonly spacingMm: number
  }
  readonly leader: {
    /** 标号与图线的图面净距；缺省时不判定。 */
    readonly labelGapMm?: number
    readonly toleranceMm: number
    /** 落版后纸面净距下限；只允许所级设置。 */
    readonly paperGapMinMm?: number
    readonly requireLeaderLines: boolean
    readonly clearanceMm: number
    readonly pushStepMm: number
    readonly pushLimitMm: number
    readonly strategy: 'diagonal-first' | 'orthogonal-first'
    /** 单次曲折策略；`single` 允许指向段后接水平收尾段（L3）。 */
    readonly bend: LeaderBendStrategy
    /** 共享基准线策略；`column` 按侧带把同组标号对齐到一条基准线，需要 `bend: 'single'`。 */
    readonly baseline: LeaderBaselineStrategy
  }
  readonly sheet: {
    readonly marginsMm: {
      readonly top: number
      readonly right: number
      readonly bottom: number
      readonly left: number
    }
  }
  readonly floors: {
    /** SVG 图面字高下限（渲染复核对 `<text>` 的量测口径）。 */
    readonly minFontMm?: number
    /** 落版后字高下限（源图字号 × pageScale 的核算口径）。 */
    readonly minCharHeightMm?: number
    readonly minStrokeWidthMm?: number
    readonly minSheetFillRatio?: number
  }
  readonly terminal: {
    readonly fallback: TerminalStyle
    readonly metrics: TerminalMetrics
  }
  /** 所级可按图型覆盖默认值；案级不可改。 */
  readonly types?: Readonly<Record<DrawingTypeId,
    Partial<Omit<DrawingStyle, 'id' | 'version' | 'basis' | 'extends' | 'office' | 'types'>>>>
}

/** 一次体例解析的结果；摘要与覆盖项进入 artifact 与验收记录。 */
export type ResolvedStyle = {
  readonly style: DrawingStyle
  /** 合并链（基线与逐级继承），用于重算与审计。 */
  readonly chain: readonly { readonly id: string; readonly version: number }[]
  /** 合并后规范 JSON（键排序）的 SHA-256。 */
  readonly digest: string
  /** 案级实际改写的字段路径。 */
  readonly overrides: readonly string[]
}
