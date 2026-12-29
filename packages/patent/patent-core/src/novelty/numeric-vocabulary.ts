/**
 * src/patent/novelty — 数值范围与单位的共享词表。
 *
 * 同一句专利文本会同时进入两条生产路径：新颖性图节点（{@link ./numeric-range.ts}）
 * 与规格校验（`@deepseek-ai/dsh-patent-tools` 的 `validate-specification`）。
 * 两侧各写一份词表时，「温度 20℃ 至 90℃」会被一侧读成区间、另一侧读成两个数值点，
 * 同一句文本因此得到互相矛盾的结论。**词表**（带符号数值、连接符、完整单位 token、单位归一、
 * 量纲与换算比例）在这里单点定义；**规则**差异留在各自实现里——规格校验要求尾随单位，因为它要用
 * 同单位的单值比对端点与中点，而新颖性判定只关心区间本身。
 *
 * 换算只覆盖同量纲的比例单位。温度按摄氏刻度同基准比较，不做 °C/°F 仿射换算：温标
 * 换算需要明确的换算依据，猜错偏置会把「不重叠」翻成「重叠」。表外单位只在两侧写法
 * 完全相同时可比——词表漏项只会让结论更保守，误认量纲会把结论推向错误方向。
 */

/**
 * 范围连接符的字符类内容：连字符、en dash、em dash、波浪号、全角波浪号，以及「至」「到」。
 * 供两侧以 `[...]` 嵌入正则；连字符放末位，避免被读成字符范围。
 */
export const NUMERIC_RANGE_SEPARATOR_CLASS = '~～至到–—-'

/**
 * 带符号数值的正则片段：可选正负号（ASCII `-` 与 `+`、全角 `－`、Unicode 减号 `−`）后跟整数或小数。
 *
 * 符号必须并入数值 token，否则 `-5至-10℃` 会被读成 `5` 与 `10` 两个正数，重叠判定整体反转。
 * 符号前一位不能是数字：`20-90` 里的连字符是连接符而不是 `90` 的负号，只扫单值的路径因此
 * 不会把正区间读成负端点。片段不含捕获组，嵌入调用方的模式时不改变组序号。
 */
export const NUMERIC_SIGNED_NUMBER_PATTERN = '(?<!\\d)[+\\-−－]?\\d+(?:\\.\\d+)?'

/**
 * 解析带符号数值片段：全角 `－` 与 Unicode 减号 `−` 先归一为 ASCII 负号。
 * @param text - 数值片段（可带符号）；正则捕获组缺席时为 undefined。
 * @returns 解析出的数值；片段缺席或不是数值时为 NaN。
 */
export function parseNumericValue(text: string | undefined): number {
  return Number(text?.replace(/[−－]/g, '-'))
}

/**
 * 可写单位的备选串（长者在前，否则交替会把 "5mg" 截成 "m"、"0.1-2MPa" 截成 "m"）。
 * 摄氏度含 `℃`／`°C`／`°c`／`°` 四种写法，规格校验侧曾漏掉小写 `°c`。
 */
export const NUMERIC_UNIT_ALTERNATION =
  '°C|℃|°c|MPa|kPa|Pa|rpm|min|mol|mm|cm|kg|mg|ml|mL|％|°|m|g|L|h|s|%'

/**
 * 汉字单位的备选串（三字、两字单位在前，单字在后），与 {@link NUMERIC_UNIT_SCALES} 的汉字键一致。
 *
 * 新颖性轨先把数值匹配出来、再从片段末尾读单位，汉字单位因而读得到；需要「单位必须
 * 写在数值后面」的路径（规格校验的端点/中点比对、权利要求特征覆盖）只有本串才能匹配
 * 中文写法。不含月、年、倍、次、转：其长度不固定或不是量，见 {@link NUMERIC_UNIT_SCALES}。
 */
export const NUMERIC_HAN_UNIT_ALTERNATION =
  '摄氏度|毫米|厘米|千米|微米|纳米|分钟|小时|毫升|千克|毫克|千帕|兆帕|摩尔|米|克|吨|升|秒|天|日|周|度|帕'

/**
 * 一段拉丁或符号单位写法：1–8 位字母或符号，可带 `^` 指数或上下标数字（`cm^3`、`mm²`）。
 */
const NUMERIC_UNIT_SEGMENT = '[A-Za-zμ%％℃℉°]{1,8}(?:\\^[0-9]+|[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]+)?'

/** 复合单位的连接符：斜线、间隔号、点运算符与星号。 */
const NUMERIC_UNIT_JOINER_CLASS = '·⋅*/'

/**
 * 拉丁与符号单位的完整 token：单段，或由连接符相连的多段（`mol/L`、`mPa·s`、`g/cm^3`）。
 *
 * 复合单位有自己的单位身份：读成 `mol` 会让浓度与物质的量按同一单位比较，读成 `m` 会把
 * 黏度当成长度。
 */
export const NUMERIC_LATIN_UNIT_TOKEN_ALTERNATION =
  `${NUMERIC_UNIT_SEGMENT}(?:[${NUMERIC_UNIT_JOINER_CLASS}]${NUMERIC_UNIT_SEGMENT})*`

/** 拉丁与汉字单位写法的合并备选串；两组之间没有前缀重叠，前者的长优先顺序得以保留。 */
export const NUMERIC_ANY_UNIT_ALTERNATION = `${NUMERIC_HAN_UNIT_ALTERNATION}|${NUMERIC_UNIT_ALTERNATION}`

/**
 * 完整单位 token 的备选串：汉字单位按共享表匹配，拉丁与符号单位读取完整写法，含复合写法。
 *
 * 用于区间与单值正则，避免已知单位前缀截断表外写法（`5mM` 不能读成 `5m`、`5mPa` 不能读成
 * `5m`、`5mol/L` 不能读成 `5mol`），并让 `mM`、`mPa`、`mol/L` 等未登记写法保留原始大小写
 * 交给归一函数判定。
 */
export const NUMERIC_UNIT_TOKEN_ALTERNATION = `${NUMERIC_HAN_UNIT_ALTERNATION}|${NUMERIC_LATIN_UNIT_TOKEN_ALTERNATION}`

/** 数值单位所属量纲。 */
type NumericUnitDimension = 'length' | 'mass' | 'volume' | 'time' | 'temperature' | 'pressure' | 'ratio' | 'amount'

/** 单位到量纲基单位的换算比例。 */
type NumericUnitScale = {
  dimension: NumericUnitDimension
  /** 1 个该单位对应的基单位数。 */
  factor: number
}

/**
 * 可换算单位表：键为归一后的单位写法（拉丁单位小写，摄氏度统一为 `°`）。
 *
 * 基单位：长度 m、质量 g、体积 L、时间 s、温度 °C 刻度、压力 Pa、比例 1、物质的量 mol。
 * 月、年等日历单位不入表：其长度不固定，不能按比例换算。
 */
const NUMERIC_UNIT_SCALES: Readonly<Record<string, NumericUnitScale>> = {
  m: { dimension: 'length', factor: 1 },
  mm: { dimension: 'length', factor: 0.001 },
  cm: { dimension: 'length', factor: 0.01 },
  km: { dimension: 'length', factor: 1000 },
  μm: { dimension: 'length', factor: 1e-6 },
  um: { dimension: 'length', factor: 1e-6 },
  nm: { dimension: 'length', factor: 1e-9 },
  米: { dimension: 'length', factor: 1 },
  毫米: { dimension: 'length', factor: 0.001 },
  厘米: { dimension: 'length', factor: 0.01 },
  千米: { dimension: 'length', factor: 1000 },
  微米: { dimension: 'length', factor: 1e-6 },
  纳米: { dimension: 'length', factor: 1e-9 },
  g: { dimension: 'mass', factor: 1 },
  mg: { dimension: 'mass', factor: 0.001 },
  kg: { dimension: 'mass', factor: 1000 },
  t: { dimension: 'mass', factor: 1e6 },
  克: { dimension: 'mass', factor: 1 },
  毫克: { dimension: 'mass', factor: 0.001 },
  千克: { dimension: 'mass', factor: 1000 },
  吨: { dimension: 'mass', factor: 1e6 },
  l: { dimension: 'volume', factor: 1 },
  ml: { dimension: 'volume', factor: 0.001 },
  升: { dimension: 'volume', factor: 1 },
  毫升: { dimension: 'volume', factor: 0.001 },
  s: { dimension: 'time', factor: 1 },
  min: { dimension: 'time', factor: 60 },
  h: { dimension: 'time', factor: 3600 },
  秒: { dimension: 'time', factor: 1 },
  分钟: { dimension: 'time', factor: 60 },
  小时: { dimension: 'time', factor: 3600 },
  天: { dimension: 'time', factor: 86400 },
  日: { dimension: 'time', factor: 86400 },
  周: { dimension: 'time', factor: 604800 },
  '°': { dimension: 'temperature', factor: 1 },
  度: { dimension: 'temperature', factor: 1 },
  摄氏度: { dimension: 'temperature', factor: 1 },
  pa: { dimension: 'pressure', factor: 1 },
  kpa: { dimension: 'pressure', factor: 1000 },
  mpa: { dimension: 'pressure', factor: 1e6 },
  帕: { dimension: 'pressure', factor: 1 },
  千帕: { dimension: 'pressure', factor: 1000 },
  兆帕: { dimension: 'pressure', factor: 1e6 },
  '%': { dimension: 'ratio', factor: 1 },
  mol: { dimension: 'amount', factor: 1 },
  摩尔: { dimension: 'amount', factor: 1 },
}

/**
 * 数值后可出现的汉字单位：换算表里的汉字写法，加上不可换算但确为单位的
 * 倍、次、转、月、年与表外生僻单位。
 *
 * 新颖性轨先匹配数值、再从片段末尾读单位，而汉字之间没有词边界，"数值 + 若干汉字"的
 * 贪心匹配会把后续普通词当成单位（"权利要求1-3任一"得到"任一"、"D1 公开了…"得到
 * "公开"）。只承认本表内的写法，读到的候选从最长起逐级缩短；表外写法退化为弱发现、
 * 不参与判定：漏掉一个生僻单位只会让结论更保守，误认一个非单位会把结论推向错误方向。
 */
export const NUMERIC_HAN_UNITS: ReadonlySet<string> = new Set([
  ...Object.keys(NUMERIC_UNIT_SCALES).filter(unit => /\p{Script=Han}/u.test(unit)),
  '倍', '次', '转', '月', '年', '分贝', '赫兹', '欧', '焦', '安', '伏', '瓦',
])

/**
 * 单位归一的展示写法：摄氏度四种写法统一为 `°`，全角百分号统一为 `%`，其余原样返回。
 * @param unit - 待归一的单位文本（大小写均可）。
 * @returns 归一后的单位。
 */
export function normalizeNumericUnit(unit: string): string {
  if (unit === '℃' || unit.toLowerCase() === '°c') return '°'
  return unit === '％' ? '%' : unit
}

/**
 * 单位写法的显式规范映射：只收录无歧义的写法别名，未列出的写法保留原始大小写。
 *
 * `mM`、`mPa`、`mS` 等表外多字母写法不能整体折成小写，否则会与 `mm`、`MPa`、`ms`
 * 发生量纲或量级碰撞；只有同一写法之间才沿用“未登记单位仅在写法相同时可比”的口径。
 */
const CANONICAL_UNIT_SPELLINGS: Readonly<Record<string, string>> = {
  '℃': '°',
  '°C': '°',
  '°c': '°',
  '°': '°',
  '%': '%',
  '％': '%',
  L: 'l',
  l: 'l',
  mL: 'ml',
  ml: 'ml',
  MPa: 'mpa',
  mpa: 'mpa',
  kPa: 'kpa',
  kpa: 'kpa',
  Pa: 'pa',
  pa: 'pa',
  rpm: 'rpm',
  min: 'min',
  mol: 'mol',
  mm: 'mm',
  cm: 'cm',
  kg: 'kg',
  mg: 'mg',
  m: 'm',
  g: 'g',
  h: 'h',
  s: 's',
}

/**
 * 按显式大小写映射归一单位写法；未列出的写法原样返回。
 * @param unit - 原文单位写法。
 * @returns 归一后的单位写法。
 */
export function normalizeNumericUnitSpelling(unit: string): string {
  const trimmed = unit.trim()
  return CANONICAL_UNIT_SPELLINGS[trimmed] ?? trimmed
}

/**
 * 查询归一后单位的量纲与换算比例。
 * @param unit - 归一后的单位文本。
 * @returns 单位换算信息；表外单位返回 undefined。
 */
export function resolveNumericUnit(unit: string): NumericUnitScale | undefined {
  return NUMERIC_UNIT_SCALES[unit]
}

/**
 * 各单位写法对应的规范键：同一单位的中英文写法归到同一个键（`毫米`→`mm`、`度`→`°`）。
 *
 * 键只表示「写的是同一个单位」，不做量纲换算：`米` 与 `毫米` 仍是两个键，换比例由
 * {@link resolveNumericUnit} 给出。用于比较两处文本是否写了相同单位的相同数值
 * （权利要求特征覆盖、端点/中点比对），不能用于判断两个量是否相等。
 */
const CANONICAL_UNIT_KEYS: Readonly<Record<string, string>> = {
  毫米: 'mm',
  厘米: 'cm',
  千米: 'km',
  微米: 'um',
  纳米: 'nm',
  米: 'm',
  毫克: 'mg',
  千克: 'kg',
  克: 'g',
  吨: 't',
  毫升: 'ml',
  升: 'l',
  分钟: 'min',
  小时: 'h',
  秒: 's',
  天: 'd',
  日: 'd',
  度: '°',
  摄氏度: '°',
  千帕: 'kpa',
  兆帕: 'mpa',
  帕: 'pa',
  摩尔: 'mol',
}

/**
 * 单位的规范键：先按 {@link normalizeNumericUnitSpelling} 做大小写敏感的别名归一，
 * 再映射为跨写法相同的键；未登记写法保留原始大小写，不再统一小写。
 * @param unit - 原文单位写法。
 * @returns 规范键；表外写法返回归一后的原样写法。
 */
export function canonicalNumericUnit(unit: string): string {
  const normalized = normalizeNumericUnitSpelling(unit)
  return CANONICAL_UNIT_KEYS[normalized] ?? normalized
}

/**
 * 将带单位数值换算到目标单位。
 * @param value - 待换算数值。
 * @param fromUnit - 原单位写法。
 * @param toUnit - 目标单位写法。
 * @returns 换算后的数值；表外单位写法不同、量纲不同或无法换算时返回 undefined。
 */
export function convertNumericValue(value: number, fromUnit: string, toUnit: string): number | undefined {
  const fromKey = canonicalNumericUnit(fromUnit)
  const toKey = canonicalNumericUnit(toUnit)
  if (fromKey === toKey) return value
  const from = resolveNumericUnit(fromKey)
  const to = resolveNumericUnit(toKey)
  if (from === undefined || to === undefined || from.dimension !== to.dimension) return undefined
  return value * (from.factor / to.factor)
}

/**
 * 换算后的两个数值是否可视为同一点。
 *
 * 换算因子是十进制小数，数学上相等的两端点（700mg 与 0.7g）可能差一个 ulp。任一值为
 * ±Infinity 或 NaN 时返回 false，避免把溢出当成共同端点而误报。
 * @param left - 第一个换算值。
 * @param right - 第二个换算值。
 * @returns 相对误差在 1e-9 内且两侧有限时为 true。
 */
export function numericValuesApproximatelyEqual(left: number, right: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  const scale = Math.max(Math.abs(left), Math.abs(right))
  return Math.abs(left - right) <= scale * 1e-9
}
