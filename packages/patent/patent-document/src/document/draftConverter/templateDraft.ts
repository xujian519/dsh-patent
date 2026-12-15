/**
 * src/document/draftConverter/templateDraft — 表单模板草案 → 模板 HTML 注入。
 *
 * 与 injectSections（元素 id → innerHTML）不同，表单模板的槽位是 data-slot 属性：
 * text 槽填充 `.fill` 文本（同一 id 多处出现则全部填充同一值，如页脚页码）；
 * choice 槽按 `data-slot="<组>:<选项>"` 给命中的 `.cb` 加 `on` 类渲染勾选；
 * blocks 槽以首个命中元素为行包装（取其内部唯一 `.fill` 为文本载体），每个
 * 正文块克隆一行，其余同名空占位元素移除；列表容器（`<ol>`/`<ul>`）不能当行包装，
 * 模板加载时即拒绝（克隆容器会让每个块都嵌一层列表）；rows 槽以 `<tr data-slot>`
 * 为行模板，按草案行数克隆并按列序填充单元格。携带 `data-page-slot` 的整页只在
 * 对应章节槽位有内容时保留——续页骨架不给内容就整页移除，不交付空白页。纯展示
 * 元素无 data-slot，天然不被触碰。
 * @module @deepseek-ai/dsh-patent-document/document/draftConverter/templateDraft
 */

import type { DraftBlock, TemplateDraft } from '@deepseek-ai/dsh-patent-core'
import { escapeRegExp } from '@deepseek-ai/dsh-value'
import { DocumentRenderError } from '../errors.ts'
import { findMatchingCloseTag, indentStartOf } from '../htmlScan.ts'
import { FORM_TEMPLATE_SCHEMAS, type FormTemplateId } from '../draftSchema/index.ts'
import { escapeHtmlText } from './escape.ts'

/** findSlotElement 的命中信息。 */
interface SlotElementHit {
  /** 开标签起始下标。 */
  start: number
  /** 完整开标签文本。 */
  openTag: string
  /** 元素标签名。 */
  name: string
  /** 内容起始下标。 */
  contentStart: number
  /** 配对闭合标签起始下标。 */
  closeStart: number
  /** 闭合标签结束下标（元素整体结束）。 */
  end: number
}

/** 构造匹配开标签上指定 data-slot 属性的正则。 */
function slotOpenTagRe(slotRef: string): RegExp {
  return new RegExp(`<([A-Za-z][A-Za-z0-9]*)((?:(?!data-slot=)[^>])*)data-slot="${escapeRegExp(slotRef)}"((?:(?!data-slot=)[^>])*)>`, 'i')
}

/** HTML 中是否存在指定 data-slot 的开标签（区分模板缺槽位与槽位缺闭合标签）。 */
function hasSlotOpenTag(html: string, slotRef: string): boolean {
  return slotOpenTagRe(slotRef).test(html)
}

/**
 * 找到 HTML 中首个携带指定 data-slot 的元素，返回开标签文本、内容区间与闭合位置。
 * @returns 命中信息；未命中（无开标签或开标签无闭合标签）返回 undefined。
 */
function findSlotElement(html: string, slotRef: string): SlotElementHit | undefined {
  const openRe = slotOpenTagRe(slotRef)
  const match = openRe.exec(html)
  if (match === null) return undefined
  const openTag = match[0]
  const start = match.index
  const contentStart = start + openTag.length
  const closeStart = findMatchingCloseTag(html, contentStart)
  if (closeStart === undefined) return undefined
  return {
    start,
    openTag,
    name: match[1] as string,
    contentStart,
    closeStart,
    // findMatchingCloseTag 的合同保证 closeStart 处即配对闭合标签起始。
    end: closeStart + html.slice(closeStart).indexOf('>') + 1,
  }
}

/** 去掉开标签上的 data-slot 属性（克隆行不再携带槽位标记）。 */
function stripSlotAttr(openTag: string): string {
  return openTag.replace(/\s*data-slot="[^"]*"/, '')
}

/** 可选页属性：整页仅在对应章节槽位有内容时保留。 */
const PAGE_SLOT_SOURCE = 'data-page-slot'

/**
 * 移除草案没有提供内容的可选页，例如固定页表单末页的续页骨架。
 *
 * 续页整页写在模板里；没有对应槽位内容时保留它，交付件就恒多一页空白。
 * 属性值必须是注册表登记的章节槽位：拼错时静默丢页比报错更难发现。
 * @param html - 注入后的 HTML。
 * @param draft - 本次草案。
 * @param sections - 模板注册表的章节槽位。
 * @returns 折叠后的 HTML；保留页的属性留给最终清理剥离。
 * @throws DocumentRenderError 属性值不是注册表章节槽位时。
 */
function foldEmptySlotPages(
  html: string,
  draft: TemplateDraft,
  sections: Record<string, unknown>,
): string {
  const filled = new Set(draft.sections
    .filter(section => (section.blocks?.length ?? 0) > 0 || (section.rows?.length ?? 0) > 0)
    .map(section => section.id))
  const openRe = new RegExp(`<([A-Za-z][A-Za-z0-9]*)\\b[^>]*\\b${PAGE_SLOT_SOURCE}="([^"]*)"[^>]*>`, 'gi')
  const pages: { slotId: string; start: number; end: number }[] = []
  for (const match of html.matchAll(openRe)) {
    const slotId = match[2] as string
    if (!Object.hasOwn(sections, slotId)) {
      throw new DocumentRenderError(
        `模板可选页 ${PAGE_SLOT_SOURCE}="${slotId}" 不是注册表章节槽位（模板与注册表不一致）`,
      )
    }
    const closeStart = findMatchingCloseTag(html, match.index + match[0].length)
    if (closeStart === undefined) continue
    pages.push({
      slotId,
      start: match.index,
      end: closeStart + html.slice(closeStart).indexOf('>') + 1,
    })
  }
  let result = html
  // 从后往前删，前面的下标保持有效。
  for (const page of [...pages].reverse()) {
    if (filled.has(page.slotId)) continue
    let start = page.start
    const lineStart = indentStartOf(result, start)
    if (lineStart > 0 && result[lineStart - 1] === '\n') start = lineStart
    result = result.slice(0, start) + result.slice(page.end)
  }
  return result
}

/** 不能充当 blocks 行包装的元素：克隆容器会让每个块各自嵌一层列表。 */
const LIST_CONTAINER_TAGS: ReadonlySet<string> = new Set(['ol', 'ul'])

/**
 * 校验 blocks 槽的行包装元素。注入按首个命中元素克隆行包装，列表容器会被逐块克隆成
 * 独立的 `<ol>`/`<ul>`，段落文本直接落在容器里、列表项又没有 `<li>`，都是非法嵌套。
 * 模板作者应把 data-slot 放到容器内的 `<li>` 上，或改用 `<p>`/`<div>`。
 * @param html - 模板 HTML。
 * @param slotId - 注册表声明的 blocks 槽位 id。
 * @throws DocumentRenderError 行包装元素是 `<ol>`/`<ul>` 时。
 */
function assertBlocksSlotWrapper(html: string, slotId: string): void {
  const hit = findSlotElement(html, slotId)
  if (hit === undefined || !LIST_CONTAINER_TAGS.has(hit.name.toLowerCase())) return
  throw new DocumentRenderError(
    `模板槽位 data-slot="${slotId}" 的行包装元素是 <${hit.name}>：blocks 槽不支持列表容器`
    + '（每个块都会克隆整个容器，产生非法嵌套）；请把 data-slot 放到容器内的 <li> 上，'
    + '或改用 <p>/<div> 作为行包装',
  )
}

/**
 * 填充 text 槽：所有 `data-slot=id` 的元素内容设置为转义后的值（填充时即剥离槽位标记）。
 * 模板没有任何同名开标签时抛错（注册表与资产不一致，静默丢值会让字段凭空消失）；
 * 开标签存在但缺闭合标签仍安全跳过，由成品清理剥离槽位标记。
 * @throws DocumentRenderError 模板缺少文本槽位时。
 */
function injectTextSlot(html: string, id: string, value: string): string {
  if (!hasSlotOpenTag(html, id)) {
    throw new DocumentRenderError(`模板缺少文本槽位 data-slot="${id}"`)
  }
  const escaped = escapeHtmlText(value)
  let result = html
  for (let guard = 0; guard < 100; guard += 1) {
    const hit = findSlotElement(result, id)
    if (hit === undefined) break
    result = result.slice(0, hit.start) + stripSlotAttr(hit.openTag) + escaped + result.slice(hit.closeStart)
  }
  return result
}

/** 勾选 choice 选项：给 `data-slot=<组>:<选项>` 的 .cb 加 on 类；模板缺选项时报错。 */
function checkChoiceOption(html: string, groupId: string, optionId: string): string {
  const ref = `${groupId}:${optionId}`
  const cbRe = new RegExp(`<span class="cb"(?![^>]*\\bon\\b)((?:(?!data-slot=)[^>])*)data-slot="${escapeRegExp(ref)}"((?:(?!data-slot=)[^>])*)>`)
  if (!cbRe.test(html)) {
    throw new DocumentRenderError(`模板缺少选项复选框 data-slot="${ref}"（注册表与模板资产不一致）`)
  }
  return html.replace(cbRe, '<span class="cb on"$1data-slot="' + ref + '"$2>')
}

/** 提取元素内容里的唯一 .fill 载体开标签；缺失时报错。 */
function requireFillCarrier(inner: string, slotId: string): string {
  const fillMatch = /<span class="fill[^"]*"[^>]*>/.exec(inner)
  if (fillMatch === null) {
    throw new DocumentRenderError(`槽位 ${slotId} 的模板元素缺少 .fill 文本载体`)
  }
  return fillMatch[0]
}

/** 把一个正文块渲染为行包装克隆：paragraph 一行，list 每项一行。 */
function renderBlockLine(wrapperOpen: string, wrapperClose: string, fillOpen: string, block: DraftBlock): string {
  if (block.kind === 'table') {
    throw new DocumentRenderError('表单模板不支持表格块（校验器应在到达转换器前拒绝）')
  }
  const texts = block.kind === 'list' ? block.items : [block.text]
  return texts.map(text => `${wrapperOpen}${fillOpen}${escapeHtmlText(text)}</span>${wrapperClose}`).join('')
}

/** 注入 blocks 章节槽：首个命中元素为行包装，逐块克隆；其余同名占位元素移除。 */
function injectBlocksSlot(html: string, slotId: string, blocks: readonly DraftBlock[]): string {
  const first = findSlotElement(html, slotId)
  if (first === undefined) {
    throw new DocumentRenderError(`模板缺少章节槽位 data-slot="${slotId}"`)
  }
  const inner = html.slice(first.contentStart, first.closeStart)
  const fillOpen = requireFillCarrier(inner, slotId)
  const wrapperOpen = stripSlotAttr(first.openTag)
  const wrapperClose = `</${first.name}>`
  const lines = blocks.map(block => renderBlockLine(wrapperOpen, wrapperClose, fillOpen, block)).join('')
  let result = html.slice(0, first.start) + lines + html.slice(first.end)
  // 移除其余同名空占位元素（连同所在行的缩进一并吞掉，不留空白尾巴）。
  for (let guard = 0; guard < 100; guard += 1) {
    const extra = findSlotElement(result, slotId)
    if (extra === undefined) break
    let start = result.indexOf(extra.openTag)
    const lineStart = indentStartOf(result, start)
    if (lineStart > 0 && result[lineStart - 1] === '\n') start = lineStart
    result = result.slice(0, start) + result.slice(extra.end)
  }
  return result
}

/** 用一行的单元格值填充行模板（依次填入模板中的空 .fill）。 */
function fillRowTemplate(rowTemplate: string, cells: readonly string[]): string {
  let index = 0
  return rowTemplate.replace(/(<span class="fill[^"]*"[^>]*>)<\/span>/g, (_match, open: string) => {
    const cell = cells[index] as string
    index += 1
    return `${open}${escapeHtmlText(cell)}</span>`
  })
}

/** 注入 rows 章节槽：`<tr data-slot=id>` 为行模板，按草案行数克隆。 */
function injectRowsSlot(html: string, slotId: string, rows: readonly (readonly string[])[]): string {
  const hit = findSlotElement(html, slotId)
  if (hit === undefined) {
    throw new DocumentRenderError(`模板缺少数据行槽位 data-slot="${slotId}"`)
  }
  const inner = html.slice(hit.contentStart, hit.closeStart)
  const fillCount = (inner.match(/<span class="fill[^"]*"[^>]*><\/span>/g) ?? []).length
  if (fillCount === 0) {
    throw new DocumentRenderError(`数据行槽位 ${slotId} 的模板行缺少 .fill 单元格`)
  }
  const rowOpen = stripSlotAttr(hit.openTag)
  const rowTemplate = `${rowOpen}${inner}</${hit.name}>`
  const rendered = rows.map((cells) => {
    if (cells.length !== fillCount) {
      throw new DocumentRenderError(`数据行槽位 ${slotId} 列数 ${cells.length} 与模板列数 ${fillCount} 不一致`)
    }
    return fillRowTemplate(rowTemplate, cells)
  }).join('')
  const start = hit.start
  return html.slice(0, start) + rendered + html.slice(hit.end)
}

/**
 * 把表单模板受控草案注入模板 HTML。
 * @param html - 模板 HTML（已做品牌注入）。
 * @param template - 表单模板 id。
 * @param draft - 已通过 validateTemplateDraft（注册表 schema）校验的草案。
 * @returns 注入后的 HTML。
 */
export function injectTemplateDraft(html: string, template: FormTemplateId, draft: TemplateDraft): string {
  const schema = FORM_TEMPLATE_SCHEMAS[template]
  // 模板加载期先校验 blocks 槽的行包装，任何注入动作之前失败。
  for (const [id, slot] of Object.entries(schema.sections)) {
    if (slot.kind === undefined || slot.kind === 'blocks') assertBlocksSlotWrapper(html, id)
  }
  let result = html
  for (const [id, value] of Object.entries(draft.fields ?? {})) {
    const slot = schema.fields?.[id]
    if (slot?.kind === 'choice') {
      const selected = Array.isArray(value) ? value : [value]
      // 同一选项重复出现只勾选一次；第二次匹配会因已带 on 类而误报缺选项。
      for (const optionId of new Set(selected)) {
        result = checkChoiceOption(result, id, optionId)
      }
      continue
    }
    if (Array.isArray(value)) {
      throw new DocumentRenderError(`槽位 ${id} 不是多选 choice 槽位，不接受数组`)
    }
    result = injectTextSlot(result, id, value)
  }
  for (const section of draft.sections) {
    if (section.blocks !== undefined) {
      result = injectBlocksSlot(result, section.id, section.blocks)
    } else if (section.rows !== undefined) {
      result = injectRowsSlot(result, section.id, section.rows)
    } else {
      // 表单模板没有 grounds 槽位（该槽位只登记在通用文档模板的注册表里），校验器应当先拒绝。
      throw new DocumentRenderError(`表单模板不支持无效理由节（槽位 ${section.id} 应为 blocks 或 rows）`)
    }
  }
  result = foldEmptySlotPages(result, draft, schema.sections)
  // 注入是一次性操作：成品不携带槽位机器，全部剥掉槽位属性。
  return result
    .replace(/\s*data-slot="[^"]*"/g, '')
    .replace(/\s*data-page-slot="[^"]*"/g, '')
}
