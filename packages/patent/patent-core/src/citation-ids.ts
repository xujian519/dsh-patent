/**
 * Citation identifiers shared by the citation check and the evidence ledger.
 *
 * The two must extract the same labels: a conclusion's `D<n>` must resolve to
 * the prior-art receipt the ledger assigns to that document. Keeping the
 * extraction in one module prevents the check and the stored receipts from
 * drifting apart.
 *
 * @module @deepseek-ai/dsh-patent-core/citation-ids
 */

/** 专利号正则（国家代码 2 位 + 至少 6 位数字 + 可选类型后缀）。
 * 短于 6 位数字的 token（如 CN1、CN12345、MP4）不是完整公开号，不作为引用标识提取；
 * 边界断言避免从更长字母数字串中截出专利号。已声明误匹配面（对齐 Sati 决策"仅提取专利号"）：
 * ZL 前缀的中国实用新型（"ZL201311234567.X" 会截掉 ".X" 后缀）。 */
export const PATENT_NUMBER_RE = /(?<![A-Z0-9])[A-Z]{2}\d{6,14}[A-Z]?\d*(?![A-Z0-9])/g

/** 解析专利号的完整身份：国家代码 + 至少 6 位数字主体；忽略公开/授权类型后缀。 */
type PatentIdentity = { readonly country: string; readonly body: string }

const PATENT_IDENTITY_RE = /^([A-Z]{2})(\d{6,14})(?:[A-Z]\d*)?$/

/**
 * 解析单个专利号身份；结构不完整时返回 undefined。
 * @param id - 待解析的专利号。
 * @returns 国家代码与数字主体；不合法时为 undefined。
 */
export function parsePatentIdentity(id: string): PatentIdentity | undefined {
  const match = PATENT_IDENTITY_RE.exec(id)
  if (match === null) return undefined
  // 正则的两个捕获组均为必选；match 非空即两组均有值。
  return { country: match[1] as string, body: match[2] as string }
}

/** 文档标识正则（对比文件2 / 证据1 / D3；D 标识前后须为非字母数字字符，兼容 JSON 键内提取）。 */
const DOC_LABEL_RES = [/(?:对比文件|证据)\s*(\d+)/g, /(?:^|[^\p{L}\p{N}])D(\d+)(?=$|[^\p{L}\p{N}])/gu]

/** Extract patent publication numbers from one text. */
function patentNumbers(text: string): string[] {
  return [...new Set([...text.matchAll(PATENT_NUMBER_RE)].map(match => match[0]))]
}

/** Extract normalized document labels (`D<n>`) from one text. */
function documentLabels(text: string): string[] {
  const labels: string[] = []
  // 两个模式都恰好带一个必选捕获组，故 m[1] 必有值。
  for (const re of DOC_LABEL_RES) {
    for (const m of text.matchAll(re)) labels.push(`D${m[1]}`)
  }
  return [...new Set(labels)]
}

/**
 * 从文本提取引用标识：同时保留专利号与归一文档标识（对比文件2 → D2）。
 * 两类标识分别校验，不能因出现一个真实专利号就跳过同句的虚构 D 标号。
 * @param text - 要提取的引用文本（结论/检索命中拼接）。
 * @returns 去重后的引用标识列表，专利号在前、文档标识在后。
 */
export function extractCitationIds(text: string): string[] {
  return [...new Set([...patentNumbers(text), ...documentLabels(text)])]
}

/**
 * 从单篇检索命中提取标识（title + url + 可选 patent 字段）。
 * @param doc - 检索命中条目（对象字段任意）。
 * @returns 从该命中提取的引用标识列表。
 */
export function extractDocIds(doc: unknown): string[] {
  if (doc === null || typeof doc !== 'object') return []
  const record = doc as Record<string, unknown>
  const parts = [record.title, record.url, record.patent].filter(v => typeof v === 'string').join(' ')
  const patents = patentNumbers(parts)
  return patents.length > 0 ? patents : documentLabels(parts)
}
