/**
 * 中文数字 → 阿拉伯数字的解析（纯函数）。
 *
 * 法条引用的条/款/项号以中文数字书写，两个域的引用语法在归一化前都要先读数。
 * 该读者与渲染对偶 {@link formatCnNumber} 同包，避免读写两侧漂移。
 * @module @deepseek-ai/dsh-law-core/cn-number
 */

/**
 * 法条数字 token 的共享字符语法：中文数字与阿拉伯数字，包含千位。
 *
 * 基础引用、续指与未识别扫描都使用这一字符串构造正则，避免三份字符类漂移；
 * 解析器在此基础上执行严格的序文法，畸形的数字 token 会被拒绝并留给未识别
 * 扫描报告。
 */
export const ARTICLE_NUMBER_SOURCE = '[〇零一二三四五六七八九十百千0-9]{1,8}'

/** Chinese numeral digits and the zero placeholder, by value. */
const CN_DIGITS: Record<string, number> = {
  〇: 0,
  零: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

const CN_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
}

/**
 * 中文数字 → 阿拉伯数字。支持十/百/千位组合与规范零占位（"第一百零二条" → 102，
 * "一千二百三十四" → 1234）；"十"开头按 10 计（"第十条" → 10）。
 * 阿拉伯数字直接返回；含非法字符、单位顺序错误、单位前出现连续非零数字
 * （"第十二三条"）、零位于单位前/末尾/连续出现，或缺少规范零占位时返回 null，
 * 避免把畸形数字读成另一条。
 * @param raw - 待解析的中文数字字符串。
 * @returns 解析出的阿拉伯数字，非法输入返回 null。
 */
export function parseCnNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (/^[0-9]+$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10)
    return Number.isSafeInteger(value) ? value : null
  }
  if (trimmed === '〇' || trimmed === '零') return 0

  let total = 0
  let pendingDigit: number | null = null
  let lastPlace = Number.POSITIVE_INFINITY
  let hasUnit = false
  let zeroPending = false

  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed.charAt(index)
    const unit = CN_UNITS[ch]
    if (unit !== undefined) {
      if (unit >= lastPlace) return null
      let coefficient: number
      if (pendingDigit === null) {
        // 十 may stand alone (十五 = 15); 百 and 千 need a leading digit.
        if (unit !== 10) return null
        coefficient = 1
      } else {
        coefficient = pendingDigit
        pendingDigit = null
      }
      const skipped = lastPlace !== Number.POSITIVE_INFINITY && lastPlace / unit > 10
      if (lastPlace !== Number.POSITIVE_INFINITY && skipped !== zeroPending) return null
      total += coefficient * unit
      lastPlace = unit
      hasUnit = true
      zeroPending = false
      continue
    }

    const digit = CN_DIGITS[ch]
    if (digit === undefined) return null
    if (digit === 0) {
      if (pendingDigit !== null || !hasUnit || zeroPending) return null
      const next = trimmed.charAt(index + 1)
      const nextDigit = CN_DIGITS[next]
      // A zero placeholder must be followed by a nonzero digit; it can neither
      // precede a unit directly nor sit at the end or next to another zero.
      if (nextDigit === undefined || nextDigit === 0) return null
      zeroPending = true
      continue
    }
    if (pendingDigit !== null) return null
    pendingDigit = digit
  }

  if (pendingDigit !== null) {
    const skipped = lastPlace !== Number.POSITIVE_INFINITY && lastPlace > 10
    if (lastPlace !== Number.POSITIVE_INFINITY && skipped !== zeroPending) return null
    total += pendingDigit
  }
  return total
}
