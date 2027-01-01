/**
 * 落版图号的解析：校验自定义图号是否符合目标法域写法，缺省时按法域生成。
 *
 * DOT 附图与结构线稿的落版入口共用这一处实现；面板后缀只由 DOT 附图传入。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-caption
 */

import { PatentToolError } from '../error.ts'
import { captionMatches, figureCaption } from './office-profile.ts'
import type { OfficeProfile } from './office-profile.ts'

/**
 * 解析本次落版使用的图号。
 * @param input - 工具输入中的自定义图号与图号/附图总数。
 * @param options - 目标法域规格、面板后缀与出错时记录的工具名。
 * @returns 落版图号（含面板后缀）；该法域要求单幅不编号或输入为空时 undefined。
 * @throws PatentToolError('invalid_tool_input') 自定义图号不符合该法域写法，或图号/附图总数超出允许范围时。
 */
export function resolveFigureCaption(
  input: { caption?: string | undefined; figure_number?: number | undefined; figure_count?: number | undefined },
  options: { profile: OfficeProfile; suffix?: string | undefined; tool: 'generate_patent_figure' | 'generate_structure_figure' | 'draft_patent_figure' },
): string | undefined {
  const figureNumber = input.figure_number ?? 1
  // 总数缺省取图号：图 4 不可能属于只有 1 幅的案卷；旧默认值让合法的多图调用报错。
  const figureCount = input.figure_count ?? Math.max(1, figureNumber)
  try {
    if (input.caption !== undefined && input.caption !== '' && !captionMatches(options.profile, input.caption, figureNumber, figureCount)) {
      const expected = figureCaption(options.profile, figureNumber, figureCount)
      throw new Error(
        expected === undefined
          ? `该法域在附图不足两幅时不编号，不能自定义 caption「${input.caption}」`
          : `自定义 caption「${input.caption}」不符合该法域写法，应为「${expected}」`,
      )
    }
    const base = input.caption ?? figureCaption(options.profile, figureNumber, figureCount)
    if (base === undefined || base === '') return undefined
    return `${base}${options.suffix ?? ''}`
  } catch (error) {
    /* v8 ignore next -- captionMatches/figureCaption 只抛 Error；非 Error 是防御性文案。 */
    const reason = error instanceof Error ? error.message : String(error)
    throw new PatentToolError('invalid_tool_input', `落版参数非法：${reason}`, { tool: options.tool })
  }
}
