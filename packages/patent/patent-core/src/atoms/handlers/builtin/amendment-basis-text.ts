/**
 * amendment-basis 的答复正文与权利要求段解析。
 *
 * 从答复正文中定位“修改后权利要求”段并拆分权项，判定正文是否提到修改：
 * 完全没有修改表述时 A33 不适用；提到修改却缺修改后权利要求段时不能放行。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/amendment-basis-text
 */

/** 权利要求段标题（独占一行）。 */
const CLAIM_HEADING =
  /^(?:#{1,6}\s*)?(?:修改后(?:的)?)?(?:独立)?权利要求(?:书)?(?:全文)?\s*[:：]?\s*(?:如下)?\s*$/

/** 标题后直接跟正文的一行，如“修改后权利要求书：1. 一种……”。 */
const CLAIM_HEADING_PREFIX =
  /^(?:#{1,6}\s*)?(?:修改后(?:的)?)?(?:独立)?权利要求(?:书)?(?:全文)?\s*[:：]\s*(.+)$/

/**
 * 答复正文提到修改的表述。缺「修改后权利要求」段时，只有完全没有这些表述
 * 才能把 A33 记为不适用；否则修改是否超范围无从核对，不能放行。
 */
const AMENDMENT_INDICATION = /(?:修改|补正|删除|替换|改[成正]|将权利要求\s*\d+|权项\s*\d+)/

/** 明确表示「没有修改」的表述；判定修改迹象前先剔除。 */
const NO_AMENDMENT_PHRASE =
  /(?:未|没有|无需|并未|未曾|未作|未进行|不)(?:对[^。；]{0,20})?(?:修改|补正|删除|替换|改[成正])/g

/**
 * 答复正文是否提到修改。
 * @param text - 答复正文。
 * @returns 存在未被否定的修改表述时为 true。
 */
export function mentionsAmendment(text: string): boolean {
  const body = text
    .split('\n')
    .filter(line => !CLAIM_HEADING.test(line.trim()) && !CLAIM_HEADING_PREFIX.test(line.trim()))
    .join('\n')
  return AMENDMENT_INDICATION.test(body.replace(NO_AMENDMENT_PHRASE, ''))
}

/** 权利要求段之后的结构性标题（Markdown 标题、编号标题、分隔线）。 */
const SECTION_MARKER =
  /^(?:#{1,6}\s+.+|[一二三四五六七八九十]+[、.．].*|[-*_]{3,})$/

/** 权利要求段之后的文本节标题（含 Markdown 强调与声明行）。 */
const SECTION_KEYWORD =
  /^(?:\*{1,2}\s*)?(?:修改对照表|本案事实|适用规则|意见陈述|其他缺陷|证据与引用|结论与请求|结论|证据|附件|声明|申请人声明|代理人声明)\s*[:：]?/

/** 文本节标题前的序号或括号编号前缀。 */
const SECTION_NUMBER_PREFIX = /^(?:[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十]+[)）])\s*/

/** 权项起始标记：行首编号，可带“权利要求”前缀。 */
const CLAIM_MARKER = /^\s*(?:权利要求\s*)?(\d+)\s*[.、．：:)）]\s*/

/** 一条修改后权项及其编号。 */
export type ClaimSegment = {
  /** 权项编号（原样字符串）。 */
  number: string
  /** 权项正文。 */
  text: string
}

/**
 * 去掉包住整行的 Markdown 强调标记：模型常把段标题写成 `**权利要求全文**`，
 * 标记参与匹配会让标题认不出来。
 * @param line - 去空白后的行文本。
 * @returns 去掉首尾成对强调标记的行文本。
 */
function unwrapEmphasis(line: string): string {
  const wrapped = /^(\*{1,3}|_{1,3})(.*)\1$/u.exec(line)
  return (wrapped?.[2] ?? line).trim()
}

/**
 * 从文本中截取“修改后权利要求”段。
 * @param text - 答复正文或修改稿。
 * @returns 权利要求段正文；没有该标题时返回 undefined。
 */
export function extractClaimsSection(text: string): string | undefined {
  const lines = text.split(/\r?\n/u)
  let start = -1
  let inline = ''
  for (const [index, line] of lines.entries()) {
    const trimmed = unwrapEmphasis(line.trim())
    if (CLAIM_HEADING.test(trimmed)) {
      start = index + 1
      break
    }
    const prefix = CLAIM_HEADING_PREFIX.exec(trimmed)
    if (prefix !== null) {
      start = index + 1
      /* v8 ignore next -- CLAIM_HEADING_PREFIX always captures the inline body. */
      inline = prefix[1]?.trim() ?? ''
      break
    }
  }
  if (start < 0) return undefined

  const body: string[] = inline.length > 0 ? [inline] : []
  for (const line of lines.slice(start)) {
    const trimmed = unwrapEmphasis(line.trim())
    if (SECTION_MARKER.test(trimmed) || SECTION_KEYWORD.test(trimmed.replace(SECTION_NUMBER_PREFIX, ''))) break
    body.push(line)
  }
  const content = body.join('\n').trim()
  return content.length > 0 ? content : undefined
}

/**
 * 按权项编号拆分权利要求段。
 * @param section - 权利要求段正文。
 * @returns 权项列表；没有编号标记时整段视为权项 1。
 */
export function parseClaims(section: string): ClaimSegment[] {
  const claims: ClaimSegment[] = []
  let current: { number: string; lines: string[] } | undefined
  for (const line of section.split(/\r?\n/u)) {
    const marker = CLAIM_MARKER.exec(line)
    if (marker !== null) {
      if (current !== undefined) {
        claims.push({ number: current.number, text: current.lines.join('\n').trim() })
      }
      /* v8 ignore next -- CLAIM_MARKER always captures the claim number. */
      current = { number: marker[1] ?? '1', lines: [line.slice(marker[0].length)] }
      continue
    }
    if (current !== undefined) current.lines.push(line)
  }
  if (current !== undefined) {
    claims.push({ number: current.number, text: current.lines.join('\n').trim() })
  }
  if (claims.length === 0) claims.push({ number: '1', text: section.trim() })
  return claims.filter(claim => claim.text.length > 0)
}
