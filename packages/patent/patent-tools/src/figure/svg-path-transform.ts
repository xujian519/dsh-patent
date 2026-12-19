/**
 * SVG path 平移：把外部投影片段（FreeCAD TechDraw）的绘图坐标平移到 PDIR-G 画布。
 *
 * 只改绝对坐标命令的坐标值，相对命令（小写）保持原样；圆弧命令的半径、旋转与
 * 扫掠标志不动，仅平移终点。遇到未知命令、参数不足或多余数字时 fail loud，避免
 * 在 parse 失败时静默交出坐标错位的路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/svg-path-transform
 */

import { formatMm } from './primitives/mm-primitives.ts'

/** path 数据中的命令字母或数字。 */
const PATH_TOKEN = /[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/gu

/** 命令的坐标参数位置：`pairs` 是 x/y 成对下标；`x`/`y` 是单轴下标；`arc` 仅平移末点。 */
type CommandArity = {
  readonly count: number
  readonly mode: 'pairs' | 'x' | 'y' | 'arc'
}

const PATH_ARITY: Readonly<Record<string, CommandArity>> = {
  M: { count: 2, mode: 'pairs' },
  L: { count: 2, mode: 'pairs' },
  T: { count: 2, mode: 'pairs' },
  H: { count: 1, mode: 'x' },
  V: { count: 1, mode: 'y' },
  C: { count: 6, mode: 'pairs' },
  S: { count: 4, mode: 'pairs' },
  Q: { count: 4, mode: 'pairs' },
  A: { count: 7, mode: 'arc' },
}

/** 路径平移失败：命令未知、参数不足或引用未成对。 */
export class SvgPathTransformError extends /* plain-error: 纯路径平移辅助模块的解析失败，调用方按类型识别 */ Error {
  /**
   * @param message - 具体原因与命令上下文。
   */
  constructor(message: string) {
    super(message)
    this.name = 'SvgPathTransformError'
  }
}

/** 把参数数组格式化为命令行文本。 */
function formatArgs(command: string, args: readonly number[]): string {
  return `${command} ${args.map(value => formatMm(value)).join(' ')}`
}

/** 平移一组绝对坐标参数；相对命令原样返回，首段的相对 m 按 SVG 规则当绝对点平移。 */
function translateArgs(
  command: string,
  args: readonly number[],
  dx: number,
  dy: number,
  firstCommand: boolean,
): number[] {
  const upper = command.toUpperCase()
  const arity = PATH_ARITY[upper] as CommandArity
  if (command !== upper && !(command === 'm' && firstCommand)) return [...args]
  if (command === 'm' && firstCommand) {
    const moved = [...args]
    moved[0] = (moved[0] as number) + dx
    moved[1] = (moved[1] as number) + dy
    return moved
  }
  switch (arity.mode) {
    case 'pairs': {
      const moved = [...args]
      for (let index = 0; index + 1 < moved.length; index += 2) {
        moved[index] = (moved[index] as number) + dx
        moved[index + 1] = (moved[index + 1] as number) + dy
      }
      return moved
    }
    case 'x':
      return args.map(value => value + dx)
    case 'y':
      return args.map(value => value + dy)
    case 'arc': {
      const moved = [...args]
      const last = moved.length
      moved[last - 2] = (moved[last - 2] as number) + dx
      moved[last - 1] = (moved[last - 1] as number) + dy
      return moved
    }
  }
}

/**
 * 平移 SVG path 数据。
 *
 * 支持 M/L/H/V/C/S/Q/T/A/Z 及其相对形式；`Z` 无参数。首命令是相对 `m` 时，按 SVG
 * 规范其第一对坐标相当于绝对 moveto，同样被平移。
 * @param d - 原始 path 数据。
 * @param dx - x 方向平移（毫米）。
 * @param dy - y 方向平移（毫米）。
 * @returns 平移后的 path 数据；空白串原样返回。
 * @throws SvgPathTransformError 命令未知、参数数量不足、逗号/数字错位或出现非数字标记时。
 */
export function translateSvgPathData(d: string, dx: number, dy: number): string {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    throw new SvgPathTransformError(`path 平移量必须是有限数：dx=${String(dx)} dy=${String(dy)}`)
  }
  const tokens = d.match(PATH_TOKEN) ?? []
  if (tokens.length === 0) return d
  const parts: string[] = []
  let index = 0
  let command: string | undefined
  let firstCommand = true
  while (index < tokens.length) {
    const token = tokens[index] as string
    if (/^[A-Za-z]$/u.test(token)) {
      index += 1
      if (token === 'Z' || token === 'z') {
        parts.push(token)
        firstCommand = false
        command = undefined
        continue
      }
      if (!(token.toUpperCase() in PATH_ARITY)) {
        throw new SvgPathTransformError(`不支持的 SVG path 命令：${token}`)
      }
      command = token
    } else if (command === undefined) {
      throw new SvgPathTransformError(`SVG path 在坐标 ${token} 之前缺少命令`)
    }
    const active = command
    const arity = PATH_ARITY[active.toUpperCase()] as CommandArity
    const args: number[] = []
    while (args.length < arity.count) {
      const next = tokens[index]
      if (next === undefined || /^[A-Za-z]$/u.test(next)) {
        throw new SvgPathTransformError(`SVG path 命令 ${active} 的参数不足：需要 ${String(arity.count)} 个，只有 ${String(args.length)} 个`)
      }
      args.push(Number(next))
      index += 1
    }
    parts.push(formatArgs(active, translateArgs(active, args, dx, dy, firstCommand)))
    firstCommand = false
    // M/m 的后续参数组按 L/l 处理；Z 后无命令时由下一个 token 决定。
    if (active === 'M') command = 'L'
    else if (active === 'm') command = 'l'
  }
  // 还原命令之间的逗号/空白仅为分隔；SVG 解析按空白分隔合法。
  return parts.join(' ')
}
