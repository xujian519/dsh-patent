/**
 * 正文附图标记的两种写法：`名称（N）` 与 `名称N`。
 *
 * 中国撰写里裸标号（`壳体1`）比括号形更常见，同物同号/同号异物检查必须两种都认。
 * 抽取器放在 `patent-core`：`patent-tools` 的跨图一致性与说明书用语检查共用它，
 * 反向依赖（tools → core）保持单向。裸标号误报靠三道过滤：数字后的边界、数字前的
 * 编号词、标准件与数量词。紧邻上一个部件标号的关系动词、被动与否定前缀不并入
 * 下一个部件名，仍保留「支撑座」「驱动轴」这类以动词词根开头的合法名称。
 * @module @deepseek-ai/dsh-patent-core/figure-marks
 */

/** 正文里的一个「名称 + 数字」对。 */
export type NameNumeralPair = {
  /** 部件名（已去掉引入它的动词与连接词）。 */
  readonly name: string
  /** 标号数字字符串（保留前导零；全角数字已归一为半角）。 */
  readonly numeral: string
  /** `bracketed` 是 `名称（N）`，`bare` 是 `名称N`。 */
  readonly form: 'bracketed' | 'bare'
}

/** 「名称 + 数字」对及其在原文中的起始偏移（0 起）。 */
export type NameNumeralPairMatch = NameNumeralPair & {
  readonly offset: number
}

/**
 * 回看窗口（字符）：须容纳最长前缀（`formula `、`实施例`）。窗口写小了英文
 * 前缀会整类失效，而规则本身看着仍然正确。
 */
const NUMERAL_PREFIX_WINDOW = 24

/**
 * 专用编号词：不作元件名后缀，出现即判为编号（允许句点、空白与一个左括号）。
 * `式` 在此列，但排除 `方式`/`形式`/`样式`/`模式`/`程式` 结尾的名词——「连接方式(20)」
 * 里的 20 是附图标记。
 */
const STRONG_PREFIX =
  /(?:(?<![方形样模程])式|公式|步骤|实施例|第|共|约|claims?|steps?|formula|figures?|fig)\.?\s*[（(]?\s*$/iu

/**
 * 单字编号词：同时也是常见元件名结尾（视图/水表/密封条），故只在左侧是边界、
 * 图示引用词或虚词之后才排除；否则「所述密封条（20）」会被误判成编号。
 */
const SOFT_PREFIX =
  /(?:^|[，。；：、,.;:!?（）()〔〕【】[\]「」“”"'《》\s如见参附前后上下本该此其与和及或在由对至从把将的])(?:图|表|条|项|章|节|款|例)\s*[（(]?\s*$/u

/**
 * 数字前文是否以编号词收尾（是则这个数字不是附图标记）。
 * @param textBeforeNumeral - 该数字在原文中的前文。
 * @returns 前文命中编号词时为 true。
 */
export function hasNumeralPrefix(textBeforeNumeral: string): boolean {
  const window = textBeforeNumeral.slice(-NUMERAL_PREFIX_WINDOW)
  return STRONG_PREFIX.test(window) || SOFT_PREFIX.test(window)
}

/** 引入部件名的动词与连接词；最后一个片段才是部件名。 */
const INTRODUCER = /包括|设有|设置于|安装于|连接于|固定于|位于|具有|以及|一种|与|和|及|或|在|其|该|本|所述/

/**
 * 关系动词、被动标记与否定词直接接在上一个部件标号后时，它们属于关系谓词，
 * 不是下一个部件名的一部分；仅剥离后仍保留至少两个汉字时才生效，避免截断
 * 「支撑座」「连接座」「驱动轴」这类以动词词根开头的合法名称。
 */
const RELATION_NEGATION_PREFIX = '(?:(?:并未|没有|并非|无法|不能|不得|不|未)(?:直接)?)*'

/** 关系动词词表；剥离时保留以动词词根开头的合法部件名。 */
const RELATION_VERBS = [
  '电(?:性|气)?连接', '电连', '转动连接', '固定连接', '螺纹连接', '连接', '相连', '连通', '固定',
  '焊接', '铰接', '粘接', '驱动', '带动', '传动', '支撑', '支承', '承载', '托住', '滑动', '滑设',
  '旋转', '控制', '触发', '调度', '发送', '传输', '相邻', '抵靠', '贴合', '靠近', '包括', '包含',
  '设有', '具有', '装有', '容纳', '设于', '夹持', '夹紧',
].join('|')

const RELATION_LEADING = new RegExp(
  `^(?:${RELATION_NEGATION_PREFIX}(?:由|被|受)|${RELATION_NEGATION_PREFIX}`
  + `(?:不可[\\u4e00-\\u9fff]{1,8}地)*(?:${RELATION_VERBS}))(?=[\\u4e00-\\u9fff]{2,}$)`,
  'u',
)

/** 名称以编号词收尾时，数字属于编号而非部件标号。 */
const PROCEDURAL_SUFFIX = /(?:实施例|步骤|权利要求|权项|公式|式|方案)$/

/** 名称前的数量词（`两个壳体1`）：数字是数量，不是标号。 */
const QUANTITY_PREFIX = /^[一二三四五六七八九十百千两几]+\s*个/

/** 标准件名称 + 四位数字（如 `轴承6205`）是件号，不是附图标记。 */
const STANDARD_PART_NAME = /(?:轴承|螺栓|螺母|螺钉|螺柱|垫圈|销|键)$/

/**
 * 数字之后（跳过空白）出现计量单位即说明是物理量；单字中文单位只在
 * 词尾、空白、标点或「的」前成立，避免把「壳体1安装」读成单位「安」。
 */
const VALUE_SUFFIX = new RegExp(
  '^(?:[A-Za-z%℃Ω°·‰µμ]'
  + '|(?:毫米|厘米|分米|千米|微米|纳米|千克|公斤|毫克|毫升|分钟|小时|摄氏度|兆帕|千帕|帕斯卡|牛顿|焦耳|瓦特|伏特|安培|欧姆|赫兹|千赫|兆赫)'
  + '|(?:[米克吨升倍]|度|秒)(?:$|[\\s，。；：、,.;:!?的]))',
  'u',
)

/** 数字之后允许的字符：汉字、正文标点、引号与斜线（`壳体1/壳体2`）。 */
const ALLOWED_AFTER = /^[\u4e00-\u9fff，。；：、,.;:!?/（）()〔〕【】「」“”"'《》]/

/**
 * 数字之后是否紧跟计量单位（物理量或量值，不是附图标记）。
 * @param textAfterNumeral - 数字之后的原文（可含前导空白）。
 * @returns 命中计量单位时为 true。
 */
export function isNumeralMeasurementSuffix(textAfterNumeral: string): boolean {
  const rest = textAfterNumeral.replace(/^\s+/, '')
  return rest !== '' && VALUE_SUFFIX.test(rest)
}

/** 括号形：`名称（N）` 与 `名称(N)`；数字半角与全角都认。 */
const BRACKETED_PAIR = /([\u4e00-\u9fff]{2,12})\s*[（(]\s*([0-9０-９]{1,4})\s*[）)]/gu

/** 裸形候选：汉字名后直接跟 1–4 位数字；右侧边界在 {@link isBareBoundary} 细判。 */
const BARE_PAIR = /([\u4e00-\u9fff]{2,12})([0-9０-９]{1,4})(?![0-9０-９])/gu

/**
 * 把标号前的文字缩到部件名：动词与连接词只负责引入标号。
 * @param raw - 数字前捕获到的汉字串。
 * @returns 最后一个片段（部件名）。
 */
function componentName(raw: string): string {
  const segments = raw.split(INTRODUCER)
  /* v8 ignore next -- split always yields at least one element. */
  return (segments.at(-1) ?? '').trim()
}

/** `matchAll` 的匹配对象总带 `index`。 */
function matchOffset(match: RegExpExecArray): number {
  return match.index
}

/** 捕获组文本；分组由调用方正则的必选分组保证存在。 */
function group(match: RegExpMatchArray, index: number): string {
  /* v8 ignore next -- 捕获组由调用方正则的必选分组保证存在。 */
  return match[index] ?? ''
}

/**
 * 名称与数字前文是否排除了这个候选。
 * @param name - 缩到部件名之后的名称。
 * @param before - 名称在原文中之前的文字。
 * @returns 是部件标号时为 true。
 */
function isComponentCandidate(name: string, before: string): boolean {
  if (name.length < 2) return false
  if (PROCEDURAL_SUFFIX.test(name) || QUANTITY_PREFIX.test(name)) return false
  return !hasNumeralPrefix(before)
}

/**
 * 去掉紧邻上一个标号后的关系前缀，只在不截短合法部件名时返回结果。
 * @param name - 已经过引入词切分的名称。
 * @returns 去掉关系前缀或原样返回的名称。
 */
function stripRelationLeading(name: string): string {
  return name.replace(RELATION_LEADING, '')
}

/**
 * 从一次匹配里取出名称与数字，并应用名称前缀过滤。
 * @param match - 括号形或裸形正则的一次匹配。
 * @param text - 待抽取的全文。
 * @param stripContext - 该匹配紧邻上一个部件标号时剥离关系谓词前缀。
 * @returns 合格候选；名称前缀排除该数字时为 undefined。
 */
function readCandidate(
  match: RegExpExecArray,
  text: string,
  stripContext: boolean,
): { name: string; numeral: string } | undefined {
  const rawName = group(match, 1)
  const baseName = componentName(rawName)
  const name = stripContext && baseName === rawName ? stripRelationLeading(rawName) : baseName
  const raw = group(match, 2)
  // 编号词判定看数字之前的原文（含名称本身），`如图2` 的 `图` 才能命中。
  const numeralStart = matchOffset(match) + match[0].indexOf(raw)
  if (!isComponentCandidate(name, text.slice(0, numeralStart))) return undefined
  return { name, numeral: raw.normalize('NFKC') }
}

/**
 * 裸标号右侧边界：数字后只能是汉字、标点、引号、斜线或行尾。
 *
 * 跳过空白后再判，`温度80 ℃`、`含量100 %` 这类带空格的单位同样排除；小数与千分位
 * （`2.5`、`1,000`）也不算标号。
 * @param after - 数字之后的原文。
 * @returns 右侧边界允许时为 true。
 */
function isBareBoundary(after: string): boolean {
  const rest = after.replace(/^\s+/, '')
  if (rest === '') return true
  if (isNumeralMeasurementSuffix(rest)) return false
  if (/^[.,．，][0-9０-９]/.test(rest)) return false
  return ALLOWED_AFTER.test(rest)
}

/**
 * 抽取正文中的「名称 + 数字」对，括号形与裸形都认。
 *
 * 裸形只认可读作部件标号的写法：名称 2–12 个汉字、数字 1–4 位，右侧接汉字、标点
 * 或行尾。数值、单位、实施例/图/表/步骤/权利要求等编号词、数量词与标准件件号都
 * 排除。程序性前缀判定与 {@link hasNumeralPrefix} 共用同一套词表。
 * @param text - 说明书或权利要求正文。
 * @returns 按出现顺序排列的名称/标号对（可能为空）。
 */
export function extractNameNumeralPairs(text: string): NameNumeralPair[] {
  return collectPairMatches(text).map(({ pair }) => pair)
}

/**
 * 抽取「名称 + 数字」对，并返回每一对在原文中的起始偏移。
 *
 * 结果按原文位置排序；正文语义抽取需要用它恢复同一句里部件出现的先后。
 * @param text - 说明书或权利要求正文。
 * @returns 按偏移升序排列的名称/标号对与偏移（可能为空）。
 */
export function extractNameNumeralPairMatches(text: string): NameNumeralPairMatch[] {
  return collectPairMatches(text)
    .map(({ pair, offset }) => ({ ...pair, offset }))
    .sort((left, right) => left.offset - right.offset)
}

/** 一次两种写法的原始匹配，保留原文起止用于判断紧邻关系。 */
type RawPairMatch = {
  readonly match: RegExpExecArray
  readonly form: NameNumeralPair['form']
  readonly offset: number
  readonly end: number
}

/**
 * 收集两种写法的匹配；保持旧 API 的括号形在前、裸形在后顺序。
 * @param text - 待抽取的全文。
 * @returns 名称/标号对与匹配偏移。
 */
function collectPairMatches(text: string): { pair: NameNumeralPair; offset: number }[] {
  const raw: RawPairMatch[] = []
  for (const match of text.matchAll(BRACKETED_PAIR)) {
    const offset = matchOffset(match)
    raw.push({ match, form: 'bracketed', offset, end: offset + match[0].length })
  }
  for (const match of text.matchAll(BARE_PAIR)) {
    const offset = matchOffset(match)
    raw.push({ match, form: 'bare', offset, end: offset + match[0].length })
  }
  const ordered = [...raw].sort((left, right) => left.offset - right.offset)
  const adjacent = new Set<RawPairMatch>()
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1] as RawPairMatch
    const current = ordered[index] as RawPairMatch
    if (current.offset === previous.end) adjacent.add(current)
  }
  const matches: { pair: NameNumeralPair; offset: number }[] = []
  for (const entry of raw) {
    const pair = readCandidate(entry.match, text, adjacent.has(entry))
    if (pair === undefined) continue
    if (entry.form === 'bare') {
      if (!isBareBoundary(text.slice(entry.end))) continue
      if (STANDARD_PART_NAME.test(pair.name) && pair.numeral.length >= 4) continue
    }
    matches.push({ pair: { ...pair, form: entry.form }, offset: entry.offset })
  }
  return matches
}
