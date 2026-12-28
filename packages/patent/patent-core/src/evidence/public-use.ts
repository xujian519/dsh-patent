/**
 * 使用公开四要件：时间、地点、方式与公众可获取性。
 *
 * 线索只按证据片段中的肯定表述认定；否定窗口内的命中不按肯定处理。要件缺失时
 * 说明缺什么，不推定满足。举证难度与证据链完整性同样按要件满足数分档。
 * @module @deepseek-ai/dsh-patent-core/evidence/public-use
 */

import {
  extractDateFromText,
  isBeforeReferenceDate,
  isPreciseDate,
  normalizeDeterminedDate,
  parseDateFlexible,
} from './date.ts'
import { hasText } from './signals.ts'
import type { EvidenceSpan } from './span.ts'
import type { ElementResult, EvidenceExternalInputs, FourElementsResult } from './types.ts'

/** 拉丁词指示符：按词边界匹配，避免 "us" 命中 because / use 这类子串。 */
const LATIN_INDICATOR_RE = /^[a-z][a-z -]*$/

/** 否定标记：出现在指示符之前时，片段是在否认该事实，不能按肯定认定。 */
const NEGATION_MARKERS = ['尚未', '未', '没有', '不存在', '无', '不得', '不', '非', 'not ', 'no ', 'without ', "n't "]

/** 含「不／无」但不表示否定的常见组合，判定前先从否定窗口剔除。 */
const NEGATION_EXEMPT = ['不过', '不但', '不仅', '不只', '不单', '不无', '无不', 'not only']

/** 分句边界：句读、换行与转折词。否定只作用于当前分句，不跨分句污染肯定线索。 */
const CLAUSE_BREAK = /[。；;！？!?\n，,]|(?:但是|但|然而|不过)/u

/** 指示符之后的后置否定：如「保密义务不存在」「协议未签署」。 */
const POST_NEGATION = /(?:不存在|未发生|未生效|未签署|未约定|没有|并未|不成立|不具有)/u

/**
 * Split a snippet into clauses at punctuation and contrast boundaries.
 * @param snippet - Lower-cased evidence snippet.
 * @returns Non-empty clauses in source order.
 */
function clausesOf(snippet: string, breakPattern: RegExp = CLAUSE_BREAK): string[] {
  return snippet.split(breakPattern).map(clause => clause.trim()).filter(clause => clause.length > 0)
}

/** Place clauses also split on Chinese parallel-behavior conjunctions. */
const PLACE_CLAUSE_BREAK = /[。；;！？!?\n，,]|(?:但是|但|然而|不过|并且|而且|同时|以及|且|并(?=在|于|向|由|通过|从))/u

/**
 * 指示符匹配：中文指示符按子串，拉丁指示符按词边界，不区分肯定与否定。
 * @param snippet - 已小写的待匹配文本。
 * @param keywords - 指示符表。
 * @returns 是否出现任一指示符。
 */
function containsIndicator(snippet: string, keywords: readonly string[]): boolean {
  return keywords.some(kw => indicatorPattern(kw.toLowerCase()).test(snippet))
}

/**
 * 否定感知的指示符匹配：只认定未被否定的命中。片段写「未约定保密义务」时是在
 * 排除保密义务，不能据此认定存在保密义务；写「未在中国境内销售」时也不能认定
 * 使用地在中国境内。
 * @param snippet - 已小写的待匹配文本。
 * @param keywords - 指示符表。
 * @returns 是否存在未被否定的命中。
 */
function containsAffirmed(snippet: string, keywords: readonly string[]): boolean {
  const clauses = clausesOf(snippet)
  return clauses.some(clause => keywords.some(kw => hasAffirmedOccurrence(clause, kw.toLowerCase())))
}

/**
 * 单个指示符的匹配式。拉丁指示符按词边界（前导字符在捕获组内，以便还原命中位置），
 * 中文指示符按子串。
 * @param needle - 已小写的指示符。
 * @param flags - 正则标志。
 * @returns 匹配式。
 */
function indicatorPattern(needle: string, flags = ''): RegExp {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return LATIN_INDICATOR_RE.test(needle)
    ? new RegExp(`(^|[^a-z])${escaped}(?=[^a-z]|$)`, flags)
    : new RegExp(escaped, flags)
}

/**
 * 指示符是否存在未被否定的命中。
 * @param snippet - 已小写的待匹配文本。
 * @param needle - 已小写的指示符。
 * @returns 是否命中且未被否定。
 */
function hasAffirmedOccurrence(clause: string, needle: string): boolean {
  for (const match of clause.matchAll(indicatorPattern(needle, 'g'))) {
    const start = match.index + (match[1]?.length ?? 0)
    if (!isNegatedAt(clause, start, needle.length)) return true
  }
  return false
}

/**
 * 指示符所在分句内是否带前置或后置否定。
 * @param clause - One clause of the evidence snippet.
 * @param start - Indicator start index in the clause.
 * @param length - Indicator length.
 * @returns Whether this occurrence is negated within its clause.
 */
function isNegatedAt(clause: string, start: number, length: number): boolean {
  const before = clause.slice(0, start)
  const stripped = NEGATION_EXEMPT.reduce((text, combo) => text.replaceAll(combo, ''), before)
  if (NEGATION_MARKERS.some(marker => stripped.includes(marker))) return true
  const after = clause.slice(start + length)
  return POST_NEGATION.test(after)
}


const DOMESTIC_PLACE_INDICATORS = [
  '中国', '国内', '境内', '大陆', '中华人民共和国',
  '北京', '上海', '广州', '深圳', '杭州', '成都', '南京', '武汉', '天津', '重庆', '西安',
  '苏州', '郑州', '长沙', '青岛', '厦门', '宁波', '无锡', '佛山', '合肥', '济南', '福州',
  '东莞', '沈阳', '大连', '哈尔滨', '长春', '昆明', '贵阳', '南昌', '南宁', '太原', '石家庄',
  '乌鲁木齐', '兰州', '银川', '西宁', '呼和浩特', '海口', '三亚', '香港', '澳门', '台北',
  'china', 'beijing', 'shanghai', 'guangzhou', 'shenzhen', 'hangzhou', 'chengdu', 'nanjing',
  'wuhan', 'tianjin', 'chongqing', 'hong kong', 'macau',
]
const FOREIGN_PLACE_INDICATORS = [
  '美国', '日本', '德国', '英国', '法国', '韩国', '意大利', '西班牙', '荷兰', '瑞士', '瑞典',
  '加拿大', '澳大利亚', '俄罗斯', '印度', '新加坡', '欧洲', '国外', '境外', '海外',
  '慕尼黑', '柏林', '巴黎', '伦敦', '纽约', '东京', '首尔', '法兰克福', '斯图加特',
  'united states', 'united states of america', 'usa', 'u.s.', 'u.s.a.', 'europe', 'european union',
  'international', 'germany', 'munich', 'berlin', 'japan', 'tokyo', 'uk', 'united kingdom',
  'london', 'france', 'paris', 'korea', 'seoul', 'canada', 'australia', 'singapore', 'russia',
  'switzerland', 'sweden', 'netherlands', 'italy', 'spain', 'new york',
]
const SALES_METHOD_INDICATORS = [
  '销售', '出售', '售卖', '购买',
  'sell', 'sold', 'selling', 'sale', 'sales', 'buy', 'bought', 'purchase', 'purchased', 'transaction', 'transactions',
]
const EXHIBITION_METHOD_INDICATORS = [
  '展览', '展出', '展示', '演示', 'exhibition', 'exhibitions', 'exhibit', 'exhibited', 'exhibiting', 'expo', 'fair',
  'trade show', 'trade fair', 'demonstrate', 'demonstrated', 'demonstrates', 'demonstrating', 'demonstration',
  'demonstrations',
]
const PUBLICATION_METHOD_INDICATORS = [
  '出版', '发布', '发表', '公开',
  'publish', 'published', 'publishes', 'publishing', 'publication', 'publications', 'release', 'released', 'releases',
  'post', 'posted', 'posts',
]
const OTHER_METHOD_INDICATORS = [
  '使用', '实施', '制造', '生产',
  'use', 'used', 'uses', 'using', 'usage', 'implement', 'implemented', 'implementing', 'implementation',
  'manufacture', 'manufactured', 'manufactures', 'manufacturing', 'produce', 'produced', 'produces', 'producing',
  'production',
]
const LIMITED_ACCESS_INDICATORS = ['内部', '内测', '内部测试', 'closed', 'internal', 'invite-only']
const LIMITED_AUDIENCE_PATTERNS: readonly RegExp[] = [
  new RegExp(
    'only\\s+(?:to|for)\\s+(?:employees?|staff|members?|invited(?:\\s+guests?)?|guests?|'
    + 'customers?|clients?|participants?|specific\\s+(?:people|persons?))',
    'giu',
  ),
  /(?:employees?|staff|members?|invited\s+guests?|guests?|customers?|clients?|participants?)\s+only\b/giu,
  /by\s+invitation(?:\s+only)?\b/giu,
  /limited\s+to\b/giu,
  /restricted\s+to\b/giu,
  /(?:仅|只)(?:对|向|限|供)?(?:员工|职工|会员|受邀|客户|顾客|特定人员|内部人员|嘉宾|访客)/gu,
  /(?:仅|只)限(?:于)?(?:员工|职工|会员|受邀|客户|顾客|特定人员|内部人员|嘉宾|访客)/gu,
  /(?:员工|职工|会员|内部人员|客户|顾客|嘉宾)(?:专属|专享)/gu,
]
const CONFIDENTIALITY_INDICATORS = [
  '保密', '秘密', '保密协议', '保密义务', 'confidential', 'confidentiality', 'confidentiality agreement',
  'confidentiality obligation', 'confidentiality terms', 'confidential information', 'non-disclosure', 'nda',
  'trade secret', 'trade secrets',
]
const PUBLIC_ACCESS_INDICATORS = [
  '公开', '开放', '公众', '公共',
  'public', 'publicly', 'open', 'openly', 'anyone', 'everyone',
  'publicly available', 'publicly accessible', 'publicly disclosed', 'available to the public', 'available to public',
  'open to the public', 'open to public', 'open to visitors', 'open to everyone', 'disclosed to the public',
]
const CHINESE_TERMINATION_TERMS = ['解除', '终止', '到期', '届满', '失效', '过期', '不再存在', '不再有效']
const ENGLISH_TERMINATION_PATTERN = /\b(?:expired|terminated|lifted|ended|no\s+longer\s+(?:in\s+force|effective|applies|confidential))\b/gi

/** Rewrite uppercase English country abbreviations before lowercasing so pronoun "us" stays untouched. */
function normalizePlaceAliases(text: string): string {
  return text.replace(
    /(?<![A-Za-z])U\.S\.A\.?|(?<![A-Za-z])U\.S\.(?![A-Za-z])|(?<![A-Za-z])USA(?![A-Za-z])|(?<![A-Za-z])US(?![A-Za-z])/g,
    'United States',
  )
}

function containsAffirmedPattern(snippet: string, patterns: readonly RegExp[]): boolean {
  for (const clause of clausesOf(snippet)) {
    for (const pattern of patterns) {
      for (const match of clause.matchAll(pattern)) {
        if (!isNegatedAt(clause, match.index as number, match[0].length)) return true
      }
    }
  }
  return false
}

function methodCueIn(clause: string): boolean {
  return containsAffirmed(clause, SALES_METHOD_INDICATORS)
    || containsAffirmed(clause, EXHIBITION_METHOD_INDICATORS)
    || containsAffirmed(clause, PUBLICATION_METHOD_INDICATORS)
    || containsAffirmed(clause, OTHER_METHOD_INDICATORS)
}

function parseEvidenceDate(raw: string | undefined): Date | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const normalized = normalizeDeterminedDate(raw.trim())
  return parseDateFlexible(normalized) ?? undefined
}

function publicUseDate(span: EvidenceSpan): Date | undefined {
  const fromVersion = parseEvidenceDate(span.docVersion)
  if (fromVersion !== undefined) return fromVersion
  const snippet = span.snippet ?? ''
  if (!clausesOf(snippet.toLowerCase()).some(clause => extractDateFromText(clause) !== '' && methodCueIn(clause))) {
    return undefined
  }
  return parseEvidenceDate(extractDateFromText(snippet))
}

function terminationDate(clause: string): Date | undefined {
  const extracted = extractDateFromText(clause)
  if (extracted !== '') return parseEvidenceDate(extracted)
  const year = /(\d{4})\s*年/.exec(clause)?.[1] ?? /\b((?:19|20)\d{2})\b/.exec(clause)?.[1]
  if (year === undefined) return undefined
  return new Date(Date.UTC(Number(year), 11, 31))
}

function confidentialityState(span: EvidenceSpan): 'none' | 'active' | 'terminated' | 'unknown' {
  const snippet = (span.snippet ?? '').toLowerCase()
  const publicDate = publicUseDate(span)
  let sawConfidentiality = false
  let sawUnknown = false
  for (const clause of clausesOf(snippet)) {
    if (!containsAffirmed(clause, CONFIDENTIALITY_INDICATORS)) continue
    sawConfidentiality = true
    let terminationFound = false
    for (const term of CHINESE_TERMINATION_TERMS) {
      let from = 0
      for (;;) {
        const index = clause.indexOf(term, from)
        if (index < 0) break
        const before = clause.slice(0, index)
        const negated = /(?:尚未|还未|未|没有|不曾|并未|未曾)\s*$/u.test(before)
        if (!negated) {
          if (/(?:部分|partial|partially)/u.test(clause)) return 'active'
          terminationFound = true
          break
        }
        from = index + term.length
      }
      if (terminationFound) break
    }
    if (!terminationFound) {
      for (const match of clause.matchAll(ENGLISH_TERMINATION_PATTERN)) {
        const before = clause.slice(0, match.index as number)
        const negated = /\b(?:not|never|hasn't|hadn't|wasn't|isn't)\b(?:\s+yet)?\s*$/u.test(before)
        if (!negated) {
          if (/(?:部分|partial|partially)/u.test(clause)) return 'active'
          terminationFound = true
          break
        }
      }
    }
    if (!terminationFound) return 'active'
    const ended = terminationDate(clause)
    if (ended === undefined || publicDate === undefined) {
      sawUnknown = true
      continue
    }
    if (ended.getTime() > publicDate.getTime()) return 'active'
  }
  if (!sawConfidentiality) return 'none'
  if (sawUnknown) return 'unknown'
  return 'terminated'
}

/**
 * 使用公开四要件检查（时间/地点/方式/公众可获取性，对齐 Mady evaluateFourElements）。
 * 要件只能由片段中的线索认定：未提及即 `met: false` 并说明缺什么，不推定满足；
 * 被片段否认的线索（如「未在中国境内销售」「未约定保密义务」）同样不按肯定认定。
 * @param span - 证据实体。
 * @param referenceDate - 现有技术截止日（可空）；提供时时间要件同时比较该日期。
 * @returns 四要件检查结果。
 */
export function evaluateFourElements(span: EvidenceSpan, referenceDate?: string): FourElementsResult {
  const timeElement = evaluatePublicUseTime(span, referenceDate)
  const placeElement = evaluatePublicUsePlace(span)
  const methodElement = evaluatePublicUseMethod(span)
  const accessibility = evaluatePublicUseAccessibility(span)
  const allMet = timeElement.met && placeElement.met && methodElement.met && accessibility.met
  return {
    timeElement,
    placeElement,
    methodElement,
    accessibility,
    allMet,
    overallScore: (timeElement.score + placeElement.score + methodElement.score + accessibility.score) / 4,
  }
}

function evaluatePublicUseTime(span: EvidenceSpan, referenceDate: string | undefined): ElementResult {
  const version = span.docVersion
  if (version !== undefined && version !== '') {
    if (parseDateFlexible(version) === null) {
      // 主张日期不可解析时回退到片段文本提取，与 determinePublicUseDate 的 snippet 回退保持一致，
      // 避免日期已被认定但时间要件仍判缺失。
      return timeFromSnippet(span, version, referenceDate)
    }
    const result: ElementResult = isPreciseDate(version)
      ? { met: true, score: 0.9, detail: `使用公开日期为 ${version}，格式完整` }
      : { met: true, score: 0.7, detail: `使用公开日期为 ${version}，精度不足，需补充具体日期` }
    return applyCutoff(result, normalizeDeterminedDate(version), referenceDate)
  }
  return timeFromSnippet(span, undefined, referenceDate)
}

/** 从证据片段文本提取使用公开日期；提取不到时按缺失或不可识别报告。 */
function timeFromSnippet(span: EvidenceSpan, claimed: string | undefined, referenceDate: string | undefined): ElementResult {
  const extracted = extractDateFromText(span.snippet ?? '')
  if (extracted === '') {
    if (claimed !== undefined) {
      return { met: false, score: 0.3, detail: `日期格式无法识别: ${claimed}，且片段未提供可识别日期` }
    }
    return { met: false, score: 0.25, detail: '未提供使用公开日期，无法判断是否在现有技术截止日之前' }
  }
  return applyCutoff(
    { met: true, score: 0.7, detail: `从证据片段推定使用公开日期为 ${extracted}，精度不足，需补充具体日期` },
    normalizeDeterminedDate(extracted),
    referenceDate,
  )
}

/**
 * 按现有技术截止日校正时间要件：未提供截止日时保持原判；不早于截止日时改判不满足，
 * 早于截止日时在说明中补写构成现有技术。
 * @param result - 仅按日期可得性给出的判定。
 * @param determined - 已认定并规范化的使用公开日期。
 * @param referenceDate - 现有技术截止日（可空）。
 * @returns 校正后的时间要件判定。
 */
function applyCutoff(result: ElementResult, determined: string, referenceDate: string | undefined): ElementResult {
  if (referenceDate === undefined || referenceDate === '') return result
  if (isBeforeReferenceDate(determined, referenceDate)) {
    return { ...result, detail: `${result.detail}；早于现有技术截止日 ${referenceDate}，构成现有技术` }
  }
  return {
    met: false,
    score: 0.1,
    detail: `${result.detail}；不早于现有技术截止日 ${referenceDate}，不构成现有技术`,
  }
}

function evaluatePublicUsePlace(span: EvidenceSpan): ElementResult {
  const snippet = normalizePlaceAliases(span.snippet ?? '').toLowerCase()
  const clauses = clausesOf(snippet, PLACE_CLAUSE_BREAK)
  const behaviorClauses = clauses.filter(clause => methodCueIn(clause))
  const considered = behaviorClauses.length > 0 ? behaviorClauses : clauses
  for (const clause of considered) {
    const domestic = containsAffirmed(clause, DOMESTIC_PLACE_INDICATORS)
    const foreign = containsAffirmed(clause, FOREIGN_PLACE_INDICATORS)
    if (domestic && foreign) {
      return {
        met: false,
        score: 0.25,
        detail: '片段同时出现境内与境外使用地点，无法确定公开使用发生地，需补充直接证据',
      }
    }
    if (domestic) {
      return { met: true, score: 0.85, detail: '使用行为发生在中国境内（构成国内公开）' }
    }
    if (foreign) {
      return { met: true, score: 0.8, detail: '使用行为发生在境外（构成国外公开，中国专利法采用绝对新颖性标准）' }
    }
  }
  return { met: false, score: 0.3, detail: '片段未提及使用地点，无法认定公开发生地，需补充使用地点的直接证据' }
}

function evaluatePublicUseMethod(span: EvidenceSpan): ElementResult {
  const snippet = (span.snippet ?? '').toLowerCase()
  if (containsAffirmed(snippet, SALES_METHOD_INDICATORS)) {
    return { met: true, score: 0.9, detail: '通过销售行为公开使用' }
  }
  if (containsAffirmed(snippet, EXHIBITION_METHOD_INDICATORS)) {
    return { met: true, score: 0.85, detail: '通过展览或展示行为公开使用' }
  }
  if (containsAffirmed(snippet, PUBLICATION_METHOD_INDICATORS)) {
    return { met: true, score: 0.75, detail: '通过发布/发表行为公开使用' }
  }
  if (containsAffirmed(snippet, OTHER_METHOD_INDICATORS)) {
    return { met: true, score: 0.6, detail: '通过其他方式公开使用，需进一步明确具体方式' }
  }
  return { met: false, score: 0.3, detail: '未识别出明确的使用公开方式，需补充公开方式的描述（如销售、展览、演示等）' }
}

function evaluatePublicUseAccessibility(span: EvidenceSpan): ElementResult {
  const snippet = (span.snippet ?? '').toLowerCase()
  const confidentiality = confidentialityState(span)
  if (confidentiality === 'active') {
    return { met: false, score: 0.2, detail: '存在保密义务或保密措施，可能不构成公众可获取' }
  }
  if (confidentiality === 'unknown') {
    return {
      met: false,
      score: 0.3,
      detail: '存在保密义务但无法确认其终止时点是否早于公开使用，需补充证据并说明冲突',
    }
  }
  if (containsAffirmed(snippet, LIMITED_ACCESS_INDICATORS) || containsAffirmedPattern(snippet, LIMITED_AUDIENCE_PATTERNS)) {
    return { met: false, score: 0.35, detail: '使用行为限于特定范围，非对公众开放' }
  }
  if (containsAffirmed(snippet, PUBLIC_ACCESS_INDICATORS)) {
    return { met: true, score: 0.9, detail: '使用行为对公众开放，公众可获取' }
  }
  if (containsIndicator(snippet, CONFIDENTIALITY_INDICATORS)) {
    return {
      met: false,
      score: 0.5,
      detail: '片段说明不存在保密义务，但未说明使用是否对不特定公众开放，公众可获取性要件仍未认定',
    }
  }
  return { met: false, score: 0.3, detail: '片段未提及使用是否对公众开放，无法认定公众可获取，需补充旁证' }
}

/**
 * 举证难度：按四要件满足数分档。要件缺失越多，补证负担越重。
 * @param fourElements - 四要件检查结果。
 * @returns 难度档位。
 */
export function assessBurdenDifficulty(fourElements: FourElementsResult | undefined): string {
  /* v8 ignore next -- called only from the public_use branch with a computed FourElementsResult */
  if (fourElements === undefined) return '无法评估'
  const metCount = [
    fourElements.timeElement,
    fourElements.placeElement,
    fourElements.methodElement,
    fourElements.accessibility,
  ].filter(e => e.met).length
  if (metCount >= 4) return '中'
  if (metCount >= 2) return '高'
  return '极高'
}

/**
 * 证据链完整性建议。内容哈希只作锚点陈述：未经独立核验不称"完整"。
 * @param span - 证据实体。
 * @param external - 外部输入（是否已独立核验完整性）。
 * @param fourElements - 四要件检查结果。
 * @returns 证据链完整性表述。
 */
export function assessChainIntegrity(
  span: EvidenceSpan,
  external: EvidenceExternalInputs,
  fourElements: FourElementsResult | undefined,
): string {
  /* v8 ignore next -- called only from the public_use branch with a computed FourElementsResult */
  if (fourElements === undefined) return '无法评估'
  if (fourElements.allMet) {
    if (hasText(span.contentHash) && external.integrityVerified === true) {
      return '完整（四要素齐全且内容哈希经独立核验）'
    }
    return '较完整（四要素齐全，建议补充旁证印证）'
  }
  if (hasText(span.snippet)) {
    return '需补充证据（部分要件缺失，建议提供销售合同/展览记录等直接证据）'
  }
  return '证据链不完整，建议收集多份相互印证的证据'
}
