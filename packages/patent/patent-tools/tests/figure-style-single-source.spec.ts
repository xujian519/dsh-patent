/**
 * 体例单一源守卫：渲染与布局模块不得再用模块级数值常量保存 `ResolvedStyle` 的同义字段。
 *
 * 守卫只看数值字面量声明；几何构造常量、外部标准下限与来自 `style-defaults.ts`
 * 的引用不在此列，避免用一条数值正则误伤坐标、字号比例或 GB/T 线宽下限。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FIGURE_DIR = join(import.meta.dirname, '..', 'src', 'figure')

/** 受守卫的模块：直绘图型布局、引线适配器与 SVG 外壳；实现下沉后必须指向 primitives。 */
const GUARDED = [
  'primitives/plot-layout.ts',
  'primitives/circuit-layout.ts',
  'primitives/sequence-layout.ts',
  'primitives/section-layout.ts',
  'primitives/appearance-layout.ts',
  'leader-line.ts',
  'primitives/vector-figure.ts',
  'primitives/vector-view-name.ts',
] as const

/** 模块级数值常量声明。 */
const CONSTANT = /^const\s+([A-Z0-9_]+)\s*=\s*(-?\d+(?:\.\d+)?)\b/gm

/** 名称带体例字段语义的常量：字号、线宽、剖面线角度/间距、引线净距/推步/推限。 */
const STYLE_NAME = /(FONT|STROKE_WIDTH|LINE_WIDTH|HATCH_ANGLE|HATCH_SPACING|LEADER_CLEARANCE|LEADER_PUSH)/

/** 允许保留的数值常量；每项写明非体例用途。 */
const ALLOWED: Readonly<Record<string, string>> = {
  MIN_STROKE_MM: 'GB/T 4457.4 规定的可印线宽下限，是外部标准而非本所可调样式',
  MIN_HATCH_SPACING_MM: '剖面线间距的可印下限，是外部标准而非本所可调体例间距',
  BASELINE_FONT_SIZE: 'SVG 用户单位基线，用于把引线几何随图面 scale 归一；不是体例字号',
  FALLBACK_FONT_SIZE: 'Graphviz 未声明 font-size 时的用户单位兜底；不是体例字号',
}

/** 一个违反守卫的常量。 */
type Violation = { readonly file: string; readonly name: string; readonly value: string }

/**
 * 扫描一个文件中的体例同义数值常量。
 * @param file - 模块文件名（相对 `src/figure`）。
 * @param text - 源文本。
 * @returns 违反守卫的常量。
 */
function violationsIn(file: string, text: string): Violation[] {
  const found: Violation[] = []
  for (const match of text.matchAll(CONSTANT)) {
    const name = match[1] as string
    const value = match[2] as string
    if (!STYLE_NAME.test(name)) continue
    if (ALLOWED[name] !== undefined) continue
    found.push({ file, name, value })
  }
  return found
}

describe('体例单一源守卫', () => {
  it('受守卫模块不再声明体例同义的可调数值常量', () => {
    const violations = GUARDED.flatMap(file =>
      violationsIn(file, readFileSync(join(FIGURE_DIR, file), 'utf8')),
    )
    expect(violations).toEqual([])
  })

  it('受守卫模块都是实现文件，不是只做转发的兼容入口', () => {
    for (const file of GUARDED) {
      const source = readFileSync(join(FIGURE_DIR, file), 'utf8')
      expect(source, `${file} 只剩 export * 转发，守卫会失去覆盖`).not.toMatch(/^\s*export \* from /m)
    }
  })

  it('守卫能识别新增的同义常量', () => {
    expect(violationsIn('synthetic.ts', 'const FONT_MM = 3.2\nconst STROKE_WIDTH_MM = 0.5\n'))
      .toEqual([
        { file: 'synthetic.ts', name: 'FONT_MM', value: '3.2' },
        { file: 'synthetic.ts', name: 'STROKE_WIDTH_MM', value: '0.5' },
      ])
  })

  it('豁免项写明理由，几何常量与引用不误伤', () => {
    expect(violationsIn('synthetic.ts', [
      'const MIN_STROKE_MM = 0.18',
      'const MARGIN_LEFT_MM = 22',
      'const LEADER_GAP = 10',
      'const DEFAULT_HATCH_ANGLE_DEG = DEFAULT_HATCH.angleDeg',
    ].join('\n'))).toEqual([])
  })
})
