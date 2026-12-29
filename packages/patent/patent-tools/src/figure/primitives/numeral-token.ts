/**
 * 参考标号的唯一词法：生成侧与检查侧共用这一份定义，避免位数上限与后缀
 * 口径在两处漂移。
 *
 * 两套判据分工明确：
 * - 生成侧（{@link NUMERAL_TOKEN_SOURCE}）只接受 1–4 位纯阿拉伯数字。画到图上
 *   的标号必须能被下游每一条检查认领；`10a`、`10-1` 这类写不进任何判据的文本
 *   在输入处拒绝。
 * - 检查侧（{@link NUMERAL_REF_SOURCE}）额外接受单个字母后缀。真实授权文本
 *   存在 `1a` 写法（如弹簧案），识图与正文抽取必须认得出它，否则真实标号会
 *   静默退出一致性校验；认出来之后按「图中无此号」报出，而不是悄悄跳过。
 *
 * 检查侧扫描原文的模式直接接受全角数字与全角字母后缀，捕获后再经 NFKC 归一：`１`
 * 与 `1` 是同一个标号，全角写法不会在扫描阶段就被漏掉。生成侧判据仍在归一之后匹配
 * 半角数字，写进图面的标号与检查侧读到的因此是同一形态。
 * @module @deepseek-ai/dsh-patent-tools/figure/primitives/numeral-token
 */

/** 检查侧标号数字：半角或全角阿拉伯数字。 */
const NUMERAL_REF_DIGIT_SOURCE = '[0-9０-９]'

/** 检查侧字母后缀：半角或全角。 */
const NUMERAL_REF_SUFFIX_SOURCE = '[A-Za-zＡ-Ｚａ-ｚ]?'

/** 标号两侧不算边界的字符：数字与字母，两种宽度都算。 */
const NUMERAL_NEIGHBOR_SOURCE = '[0-9A-Za-z０-９Ａ-Ｚａ-ｚ]'

/** 生成侧标号词法：1–4 位阿拉伯数字。 */
export const NUMERAL_TOKEN_SOURCE = '\\d{1,4}'

/** 检查侧标号词法：1–4 位阿拉伯数字，可带一个字母后缀；两种宽度都认。 */
export const NUMERAL_REF_SOURCE = `${NUMERAL_REF_DIGIT_SOURCE}{1,4}${NUMERAL_REF_SUFFIX_SOURCE}`

/** 生成侧整体匹配。 */
const NUMERAL_TOKEN_RE = new RegExp(`^${NUMERAL_TOKEN_SOURCE}$`)

/** 检查侧整体匹配。 */
const NUMERAL_REF_RE = new RegExp(`^${NUMERAL_REF_SOURCE}$`)

/** 括号形引用：`(10)` / `（10）` / `(1a)`。 */
const BRACKETED_REF_SOURCE = `(?<!${NUMERAL_NEIGHBOR_SOURCE})[（(]\\s*(${NUMERAL_REF_SOURCE})\\s*[)）](?!${NUMERAL_NEIGHBOR_SOURCE})`

/** 直连形引用：≥2 个汉字直接跟标号，其后是列举分隔符或行尾。 */
const BARE_REF_SOURCE = `[一-鿿]{2,}\\s*(${NUMERAL_REF_SOURCE})(?=\\s*(?:[，,；;、。：:]|$))`

/**
 * 新建括号形引用的全局正则。
 *
 * 返回新实例而不是导出正则对象：`g` 标志带 `lastIndex` 状态，共用一份会让两次
 * 扫描互相错位。
 * @returns 可直接用于 `matchAll` 的全局正则。
 */
export function createBracketedRefPattern(): RegExp {
  return new RegExp(BRACKETED_REF_SOURCE, 'gu')
}

/**
 * 新建直连形引用的全局正则。
 * @returns 可直接用于 `matchAll` 的全局正则。
 */
export function createBareRefPattern(): RegExp {
  return new RegExp(BARE_REF_SOURCE, 'gmu')
}

/**
 * 标号是否可作为图面标号写入（生成侧判据）。
 *
 * 全角数字先经 NFKC 归一：模型偶尔传 `１０`，归一后与 `10` 同等对待。
 * @param text - 候选标号（去除首尾空白后比较）。
 * @returns 是 1–4 位纯阿拉伯数字时 true。
 */
export function isNumeralToken(text: string): boolean {
  return NUMERAL_TOKEN_RE.test(text.trim().normalize('NFKC'))
}

/**
 * 把候选标号归一为规范写法（全角数字转半角），并校验它属于检查侧词法。
 * @param raw - 候选标号，允许首尾空白与全角数字。
 * @returns 归一后的标号；不属于检查侧词法时 undefined。
 */
export function normalizeNumeral(raw: string): string | undefined {
  const text = raw.trim().normalize('NFKC')
  return NUMERAL_REF_RE.test(text) ? text : undefined
}

/**
 * 标号输入的词法归一：标量转文本、去首尾空白、NFKC 归一，以数字开头时必须是 1–4 位纯数字。
 *
 * 生成侧两条通路（旧工具输入与 PDIR 显式标号）共用本函数，两处不再各写一套词法。
 * @param value - 标号输入（字符串或数字）。
 * @returns 归一后的标号；以数字开头但不满足生成侧词法时 undefined。
 */
export function normalizeNumeralInput(value: string | number): string | undefined {
  const text = String(value).trim().normalize('NFKC')
  if (/^\d/u.test(text) && !isNumeralToken(text)) return undefined
  return normalizeNumeral(text) ?? text
}

/**
 * 模式唯一捕获组的文本。
 *
 * 捕获组由模式本身保证参与匹配，`match[1]` 在类型上可空只是索引访问的通病；
 * 取 `slice(1).join('')` 拿同一段文本，不写一个永不可达的兜底分支。
 * @param match - `matchAll` 产生的一次匹配。
 * @returns 捕获组文本。
 */
function soleCapture(match: RegExpExecArray): string {
  return match.slice(1).join('')
}

/**
 * 捕获组内的标号，已归一到半角。
 *
 * 捕获组由 {@link NUMERAL_REF_SOURCE} 本身保证属于标号，因此这里不再做一次可空判定；
 * 调用方用本函数代替 `match[1] ?? ''`，后者的兼容分支永远不会走到。
 * @param match - `matchAll` 产生的一次匹配。
 * @returns 归一到半角的标号。
 */
export function capturedNumeral(match: RegExpExecArray): string {
  return soleCapture(match).trim().normalize('NFKC')
}

/**
 * 标号排序键：先按数字基值，再按字母后缀（无后缀最小）。
 * @param token - 已归一的标号。
 * @returns 可比较的数值；无法解析时按 0 处理。
 */
export function numeralOrder(token: string): number {
  const text = token.trim()
  const digits = /^\d+/.exec(text)
  if (digits === null) return 0
  const base = Number(digits[0])
  const suffix = text.slice(digits[0].length).toLowerCase()
  return base * 100 + (suffix === '' ? 0 : suffix.charCodeAt(0) - 96)
}

/**
 * 比较两个标号的顺序（供 `Array.prototype.sort` 使用）。
 * @param left - 左侧标号。
 * @param right - 右侧标号。
 * @returns 负数表示 left 在前。
 */
export function compareNumerals(left: string, right: string): number {
  return numeralOrder(left) - numeralOrder(right)
}

/**
 * 按模式收集去重标号，保持首次出现顺序。
 * @param text - 权利要求书或说明书正文。
 * @param pattern - 本次扫描专用的全局正则。
 * @param limit - 最多收集的标号数。
 * @returns 去重后的标号。
 */
function collectRefs(text: string, pattern: RegExp, limit: number): string[] {
  const found: string[] = []
  for (const match of text.matchAll(pattern)) {
    const token = capturedNumeral(match)
    if (!found.includes(token)) found.push(token)
    if (found.length >= limit) break
  }
  return found
}

/**
 * 抽取括号形标号引用，保持首次出现顺序。
 * @param text - 权利要求书或说明书正文。
 * @param limit - 最多收集的标号数。
 * @returns 去重后的标号。
 */
export function extractBracketedRefs(text: string, limit = 40): string[] {
  return collectRefs(text, createBracketedRefPattern(), limit)
}

/**
 * 抽取直连形标号引用（`壳体10`），保持首次出现顺序。
 *
 * 只认后接列举分隔符或行尾的枚举式裸标号，避免把数量词与数值范围判成标号。
 * @param text - 权利要求书或说明书正文。
 * @param limit - 最多收集的标号数。
 * @returns 去重后的标号。
 */
export function extractBareRefs(text: string, limit = 40): string[] {
  return collectRefs(text, createBareRefPattern(), limit)
}
