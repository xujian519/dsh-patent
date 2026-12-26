/**
 * 专利文书渲染核心：模板 HTML + 品牌注入 + 按 id 替换内容 + HTML/PDF 落盘。
 * @module @deepseek-ai/dsh-patent-document/document/renderPatentDocument
 */

import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, rm, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import {
  assertDeliverableName,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  resolveConfinedPath,
  resolvePatentOutputDir,
  type MatterLayoutDir,
} from '@deepseek-ai/dsh-patent-core-host'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { buildBrandStyle, loadBrandFromPath, mergeBrand } from './brandInjector.ts'
import { checkDocumentCompliance } from './documentCompliance.ts'
import { DocumentRenderError } from './errors.ts'
import { findMatchingCloseTag } from './htmlScan.ts'
import { applyParagraphNumbering } from './paragraphNumbering.ts'
import { DEFAULT_PDF_TIMEOUT_MS, renderPdf } from './pdfRenderer.ts'
import { stampPdfPageNumbers } from './pdfPageNumbers.ts'
import { collectPresentSlots, foldEmptyOptionalSections, renumberSections } from './sectionFold.ts'
import { isInternalRecordTemplate, readTemplateHtml } from './templateResolver.ts'
import type { DocumentRenderInput, DocumentRenderResult, DocumentTemplateId, RenderFormat } from './types.ts'
import { isFormTemplateId, isGenericTemplateId } from './draftSchema/index.ts'
import { groundsSectionStyles } from './draftSchema/generic.ts'
import { injectTemplateDraft, renderGenericTemplateSections, renderSpecDraftSections } from './draftConverter/index.ts'

/**
 * 历史输出目录 `.dsh/documents`。
 * 只在调用方显式传入 `outputDir` 或 `outputRoot` 时使用，不会自动成为写入根。
 */
export const DEFAULT_OUTPUT_DIR = '.dsh/documents'

/**
 * 模板对应的案卷布局子目录。名字都来自 patent-workspace-layout：
 * 检索报告在 `01-检索`，申请文件在 `04-撰写`，分析与比对意见在 `03-分析`，
 * 答复、补正与复审文书在 `05-答复`。诉讼文书与无效意见归入 `03-分析`。
 */
const TEMPLATE_LAYOUT_DIR: Record<DocumentTemplateId, MatterLayoutDir> = {
  'patentability-opinion': '03-分析',
  'search-report': '01-检索',
  'oa-response': '05-答复',
  'claims-spec': '04-撰写',
  'invalidation-opinion': '03-分析',
  'invalidation-analysis': '03-分析',
  'invalidation-defense': '05-答复',
  'rectification-response': '05-答复',
  're-examination-request': '05-答复',
  'infringement-opinion': '03-分析',
  'litigation-pleading': '03-分析',
  'right-evaluation-report': '03-分析',
  'search-report-form': '01-检索',
}

/**
 * 渲染专利文书所需的运行期依赖与写入根。
 */
export interface RenderPatentDocumentOptions {
  /** 注入的 subprocess 服务（ctx.subprocess），用于 headless Chrome 打印 PDF。 */
  subprocess: SubprocessRuntime
  /** Chrome 可执行文件覆盖；缺省时按 DSH_CHROME_PATH/CHROME_PATH/内置候选探测。 */
  chromePath?: string
  /** `workbenchCaseRoot`。与案号一起解析案卷目录。 */
  workRoot?: string
  /**
   * 显式部署覆盖。案卷目录无法解析、且调用未传 outputDir、也未点名案号时使用。
   * 缺省不回落 `.dsh/documents`。
   */
  outputRoot?: string
  /** 调用方取消信号；触发后终止 headless Chrome 进程树。 */
  signal?: AbortSignal
  /** Chrome 无头打印超时（毫秒）；缺省取 pdfRenderer 的导出默认值。 */
  pdfTimeoutMs?: number
}

/**
 * 校验输入字符串是合法的交付名，否则抛出 DocumentRenderError。
 * @param value - 待校验字符串。
 * @param label - 错误消息中的字段名（输出文件名 / 案卷号）。
 * @returns 通过校验的字符串。
 */
function assertSafeName(value: string, label: string): string {
  assertDeliverableName(value, label, message => new DocumentRenderError(message))
  return value
}

/**
 * 解析品牌配置路径。
 *
 * brandPath 的真实位置必须留在 cwd 内：模型控制的路径若允许任意绝对路径，
 * 会读取任意文件并作为 CSS 注入（信息泄露）。cwd 内的绝对路径照常接受。
 * @param input - 渲染输入。
 * @param cwd - 相对路径基准目录。
 * @returns 品牌配置绝对路径，未提供时 undefined。
 * @throws DocumentRenderError 当 brandPath 解析后的真实路径落在 cwd 之外。
 */
function resolveBrandPath(input: DocumentRenderInput, cwd: string): string | undefined {
  if (input.brandPath === undefined) return undefined
  return resolveConfinedPath(input.brandPath, cwd, '品牌配置路径', message => new DocumentRenderError(message))
}

/**
 * 将品牌 CSS 注入到 HTML 的 <head>（放在现有 <style> 之前，确保覆盖默认变量）。
 * @param html - 模板 HTML。
 * @param brandCss - 品牌 CSS 文本。
 * @returns 注入后的 HTML。
 */
function injectBrandCss(html: string, brandCss: string): string {
  const style = `<style>\n${brandCss}\n</style>`
  const headMatch = html.match(/<head[^>]*>/i)
  if (headMatch?.index !== undefined) {
    const insertAt = headMatch.index + headMatch[0].length
    return html.slice(0, insertAt) + '\n' + style + '\n' + html.slice(insertAt)
  }
  return style + '\n' + html
}

/**
 * 将注入映射按元素 id 替换为 innerHTML（claims-spec 与通用文档草案的内部注入器）。
 *
 * 命中 `<section id="x">` 时替换的是该 section 的**全部**内层内容；映射只覆盖
 * 注册槽位 id，转换器生成的槽位内容不含骨架包装与章节标题，因此骨架保持原位。
 * @param html - 模板 HTML。
 * @param sections - id → 内容映射。
 * @returns 替换后的 HTML，以及被跳过（未命中/非法）的 id 列表。
 */
function injectSections(
  html: string,
  sections: Record<string, string>,
): { html: string; skippedIds: string[] } {
  let result = html
  const skippedIds: string[] = []
  for (const [id, content] of Object.entries(sections)) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      skippedIds.push(id)
      continue
    }
    const openPattern = new RegExp(`<([A-Za-z][A-Za-z0-9]*)[^>]*id=["']${id}["'][^>]*>`, 'i')
    const openMatch = openPattern.exec(result)
    if (openMatch === null) {
      skippedIds.push(id)
      continue
    }
    const openTag = openMatch[0]
    const closeStart = findMatchingCloseTag(result, openMatch.index + openTag.length)
    if (closeStart === undefined) {
      skippedIds.push(id)
      continue
    }
    result = result.slice(0, openMatch.index) + openTag + content + result.slice(closeStart)
  }
  return { html: result, skippedIds }
}

/** 说明书附图支持的图片扩展名与 MIME 类型。 */
type SpecFigureMime = 'image/png' | 'image/jpeg' | 'image/svg+xml' | 'image/webp' | 'image/gif'

const SPEC_FIGURE_MIME: Readonly<Record<string, SpecFigureMime>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 单张说明书附图允许的最大字节数。 */
export const MAX_SPEC_FIGURE_BYTES = 16 * 1024 * 1024

/** 一次渲染中全部说明书附图允许的最大合计字节数。 */
export const MAX_SPEC_FIGURE_TOTAL_BYTES = 32 * 1024 * 1024

/** 有界读取附图时的分块大小。 */
const FIGURE_READ_CHUNK_BYTES = 64 * 1024

/** 附图未嵌入时使用的安全占位图，避免把原始路径交给 Chrome 再读取。 */
const SPEC_FIGURE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

type FigureRoots = readonly [string, ...string[]]

function confineFigurePath(file: string, roots: FigureRoots): { path: string; root: string } {
  let firstError: unknown
  for (const root of roots) {
    try {
      const path = resolveConfinedPath(file, root, '附图路径', message => new DocumentRenderError(message))
      return { path, root }
    } catch (error) {
      if (firstError === undefined) firstError = error
    }
  }
  // roots 类型保证至少一个根目录，循环未返回时首个错误必然已记录。
  throw firstError
}

function figureLimitError(size: number, totalBytes: number): DocumentRenderError | undefined {
  if (totalBytes + size > MAX_SPEC_FIGURE_TOTAL_BYTES) {
    return new DocumentRenderError(`附图总大小超过 ${String(MAX_SPEC_FIGURE_TOTAL_BYTES)} 字节上限`)
  }
  if (size > MAX_SPEC_FIGURE_BYTES) {
    return new DocumentRenderError(`附图超过单图 ${String(MAX_SPEC_FIGURE_BYTES)} 字节上限`)
  }
  return undefined
}

async function readBoundedFigure(handle: FileHandle, allowed: number, totalBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const buffer = Buffer.alloc(Math.min(FIGURE_READ_CHUNK_BYTES, allowed - total + 1))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
    if (bytesRead === 0) break
    total += bytesRead
    if (total > allowed) {
      const message = totalBytes + total > MAX_SPEC_FIGURE_TOTAL_BYTES
        ? `附图总大小超过 ${String(MAX_SPEC_FIGURE_TOTAL_BYTES)} 字节上限`
        : `附图超过单图 ${String(MAX_SPEC_FIGURE_BYTES)} 字节上限`
      throw new DocumentRenderError(message)
    }
    chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
  }
  return Buffer.concat(chunks, total)
}

function hasBytes(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  return bytes.length >= offset + expected.length
    && expected.every((value, index) => bytes[offset + index] === value)
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return Buffer.from(bytes.subarray(offset, offset + length)).toString('latin1')
}

function verifySvgFigure(bytes: Uint8Array): void {
  const text = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/u, '')
  let head = text.trimStart()
  let advanced = true
  while (advanced) {
    advanced = false
    for (const pattern of [
      /^<\?xml[\s\S]*?\?>\s*/iu,
      /^<!--[\s\S]*?-->\s*/u,
      /^<!DOCTYPE\s+svg[^>]*>\s*/iu,
    ]) {
      const match = pattern.exec(head)
      if (match?.[0] === undefined) continue
      head = head.slice(match[0].length)
      advanced = true
    }
  }
  if (!/^<svg\b/iu.test(head)) throw new DocumentRenderError('附图内容与声明格式不符：SVG 根元素无效')
  const lowered = text.toLowerCase()
  if (/<script\b/u.test(lowered) || /\son[a-z]+\s*=/u.test(lowered)
    || /javascript:/u.test(lowered) || /<foreignobject\b/u.test(lowered)) {
    throw new DocumentRenderError('SVG 附图包含可执行内容，拒绝作为静态资源嵌入')
  }
  if (/(?:xlink:href|href)\s*=\s*["']\s*(?:https?:|file:|\/\/)/iu.test(text)) {
    throw new DocumentRenderError('SVG 附图引用外部资源，拒绝嵌入')
  }
}

function verifyFigureBytes(mime: SpecFigureMime, bytes: Uint8Array): void {
  switch (mime) {
    case 'image/png':
      if (!hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        throw new DocumentRenderError('附图内容与声明格式不符：PNG 文件头无效')
      }
      return
    case 'image/jpeg':
      if (!hasBytes(bytes, 0, [0xff, 0xd8, 0xff])) {
        throw new DocumentRenderError('附图内容与声明格式不符：JPEG 文件头无效')
      }
      return
    case 'image/gif': {
      const header = asciiAt(bytes, 0, 6)
      if (header !== 'GIF87a' && header !== 'GIF89a') {
        throw new DocumentRenderError('附图内容与声明格式不符：GIF 文件头无效')
      }
      return
    }
    case 'image/webp':
      if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') {
        throw new DocumentRenderError('附图内容与声明格式不符：WEBP 文件头无效')
      }
      return
    case 'image/svg+xml':
      verifySvgFigure(bytes)
      return
  }
}

async function loadSpecFigure(
  file: string,
  roots: FigureRoots,
  totalBytes: number,
): Promise<{ mime: SpecFigureMime; bytes: Buffer }> {
  const mime = SPEC_FIGURE_MIME[extname(file).toLowerCase()]
  if (mime === undefined) throw new DocumentRenderError('不支持的附图格式')
  const confined = confineFigurePath(file, roots)
  const realPath = await realpath(confined.path)
  // realpath 可能把根内符号链接解析到根外，按真实路径再检查一次。
  resolveConfinedPath(realPath, confined.root, '附图路径', message => new DocumentRenderError(message))
  // 位或运算把 Windows 上缺失的 O_NOFOLLOW 视为 0；fstat 与 realpath 核对仍拒绝非常规文件与越界。
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(realPath, flags)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) throw new DocumentRenderError('附图不是普通文件')
    const limit = figureLimitError(stats.size, totalBytes)
    if (limit !== undefined) throw limit
    const allowed = Math.min(MAX_SPEC_FIGURE_BYTES, MAX_SPEC_FIGURE_TOTAL_BYTES - totalBytes)
    const bytes = await readBoundedFigure(handle, allowed, totalBytes)
    const confirmedPath = await realpath(realPath)
    resolveConfinedPath(confirmedPath, confined.root, '附图路径', message => new DocumentRenderError(message))
    const confirmedStats = await stat(confirmedPath)
    if (!confirmedStats.isFile() || confirmedStats.dev !== stats.dev || confirmedStats.ino !== stats.ino) {
      throw new DocumentRenderError('附图在读取期间发生变化')
    }
    verifyFigureBytes(mime, bytes)
    return { mime, bytes }
  } finally {
    await handle.close()
  }
}

/**
 * 读取 claims-spec 草案的附图并转成内嵌 data URI；不可读、越界或格式不符时
 * 用安全占位图替代并告警，不把原始路径交给 Chrome 再读取。
 * @param draft - 受控草案。
 * @param roots - 允许解析附图路径的工作根目录列表。
 * @param warnings - 告警收集数组。
 * @returns 与 draft.figureFiles 等长的 img src 列表。
 */
async function loadSpecFigureSources(
  draft: SpecDraft,
  roots: FigureRoots,
  warnings: string[],
): Promise<string[]> {
  const sources: string[] = []
  let totalBytes = 0
  for (const file of draft.figureFiles) {
    try {
      const loaded = await loadSpecFigure(file, roots, totalBytes)
      totalBytes += loaded.bytes.byteLength
      sources.push(`data:${loaded.mime};base64,${loaded.bytes.toString('base64')}`)
    } catch (error) {
      warnings.push(`附图未嵌入：${file}（${error instanceof Error ? error.message : String(error)}）`)
      sources.push(SPEC_FIGURE_PLACEHOLDER)
    }
  }
  return sources
}

/**
 * 解析本次渲染的受控草案注入：claims-spec 走 SpecDraft（转换器生成结构），
 * 其余十二个模板走 templateDraft（表单按 data-slot 注入，通用文档按元素 id 注入）。
 * 两种草案互斥；都不传时按模板骨架原样渲染。
 * @param html - 模板 HTML（品牌注入后）。
 * @param input - 渲染输入。
 * @param figureRoots - 解析附图路径的允许工作根目录。
 * @param warnings - 告警收集数组。
 * @returns 注入后的 HTML，以及未命中模板的草稿 section id。
 */
async function resolveDraft(
  html: string,
  input: DocumentRenderInput,
  figureRoots: FigureRoots,
  warnings: string[],
): Promise<{ html: string; skippedIds: string[] }> {
  if (input.draft !== undefined) {
    if (input.templateDraft !== undefined) {
      throw new DocumentRenderError('draft 与 templateDraft 互斥：一次渲染只传一份草案')
    }
    if (input.template !== 'claims-spec') {
      throw new DocumentRenderError(`模板 ${input.template} 不接受 SpecDraft 草案：draft 的 claims-spec 结构仅用于 claims-spec；其余模板用表单/通用草案结构（同样走 draft 参数）`)
    }
    const figureSrcs = await loadSpecFigureSources(input.draft, figureRoots, warnings)
    return injectSections(html, { ...renderSpecDraftSections(input.draft, figureSrcs) })
  }
  if (input.templateDraft !== undefined) {
    if (input.template === 'claims-spec') {
      throw new DocumentRenderError('claims-spec 请用 draft 参数（SpecDraft 结构）：templateDraft 仅用于其余十二个模板')
    }
    if (isFormTemplateId(input.template)) {
      return { html: injectTemplateDraft(html, input.template, input.templateDraft), skippedIds: [] }
    }
    return injectSections(html, renderGenericTemplateSections(
      html,
      input.templateDraft,
      groundsSectionStyles(input.template),
    ))
  }
  return { html, skippedIds: [] }
}

/**
 * 折叠「槽位无内容」的可选块，并在确实折叠过时重编章节序号。
 *
 * 只有通用文档模板路径生效：表单模板按 data-slot 注入、claims-spec 由转换器重建结构，
 * 两者的章节由注册表决定，不存在「模板写了、草案没给」的空节。告警随渲染结果返回，
 * 让人工知道成品比模板少哪几节——少节是可感知的改动，不能悄悄发生。
 * @param html - 草案注入后的 HTML。
 * @param input - 渲染输入。
 * @param warnings - 渲染告警收集数组。
 * @returns 折叠（必要时重编号）后的 HTML。
 */
function foldDraftSections(html: string, input: DocumentRenderInput, warnings: string[]): string {
  if (input.templateDraft === undefined || !isGenericTemplateId(input.template)) return html
  const folded = foldEmptyOptionalSections(html, collectPresentSlots(input.templateDraft))
  for (const block of folded.folded) {
    warnings.push(`已折叠空节：${block.title}（槽位 ${block.id} 无内容）`)
  }
  // 没折叠过就不重编号：其他模板的既有编号一个字符都不动。
  return folded.folded.length === 0 ? folded.html : renumberSections(folded.html)
}

/**
 * 页脚总页数占位是否存在。只看 `<span>` 标签，避免把样式表里的属性选择器当成占位。
 * @param html - 模板 HTML。
 * @returns 存在 `data-doc-page-total` 的 span 时为 true。
 */
function hasPageTotalPlaceholder(html: string): boolean {
  return /<span\b[^>]*\bdata-doc-page-total\b/i.test(html)
}

/**
 * 统计表单模板的分页外壳数量（class 含 `page` token 的元素）。
 * @param html - 表单模板 HTML。
 * @returns 分页外壳数量。
 */
function countTemplatePages(html: string): number {
  return [...html.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sclass="(?:[^"]*\s)?page(?:\s[^"]*)?"[^>]*>/gi)].length
}

/**
 * 把 PDF 页数回填到 HTML 页脚，并去掉占位的 `hidden` 属性。
 * @param html - 待回填的 HTML。
 * @param pageCount - PDF 页数。
 * @returns 回填后的 HTML；没有匹配到的占位保持原样。
 */
function backfillPageCount(html: string, pageCount: number): string {
  const count = /(<b\b[^>]*\bdata-doc-page-count\b[^>]*>)[\s\S]*?(<\/b>)/i
  let result = html.replace(count, `$1${String(pageCount)}$2`)
  const total = /<span\b([^>]*\bdata-doc-page-total\b[^>]*)>/i
  result = result.replace(total, (_match: string, attributes: string) =>
    `<span${attributes.replace(/\s+hidden(?=\s|$)/i, '')}>`)
  // 表单模板的页脚是空占位：按出现顺序逐页填序号与总页数。
  let pageIndex = 0
  result = result.replace(
    /<span\b([^>]*\bdata-doc-page-index\b[^>]*)>\s*<\/span>/gi,
    (_match: string, attributes: string) => {
      pageIndex += 1
      return `<span${attributes.replace(/\s+hidden(?=\s|$)/i, '')}>${String(pageIndex)}</span>`
    },
  )
  result = result.replace(
    /<span\b([^>]*\bdata-doc-page-total\b[^>]*)>\s*<\/span>/gi,
    (_match: string, attributes: string) =>
      `<span${attributes.replace(/\s+hidden(?=\s|$)/i, '')}>${String(pageCount)}</span>`,
  )
  return result
}

/**
 * 渲染并落盘专利文书（HTML，可选 PDF）。
 * @param input - 渲染输入。
 * @param cwd - 相对路径基准目录。
 * @param options - 注入的 subprocess 服务与 Chrome/目录覆盖。
 * @returns 生成的 HTML/PDF 路径、PDF 错误与告警。
 */
export async function renderPatentDocument(
  input: DocumentRenderInput,
  cwd: string,
  options: RenderPatentDocumentOptions,
): Promise<DocumentRenderResult> {
  const warnings: string[] = []

  // 先校验输入名再解析与创建目录：非法输入不得留下空目录。
  const name = assertSafeName(input.outputName, '输出文件名')
  const outputDir = resolvePatentOutputDir(
    input,
    cwd,
    {
      layoutDir: TEMPLATE_LAYOUT_DIR[input.template],
      ...(options.workRoot === undefined ? {} : { workRoot: options.workRoot }),
      ...(options.outputRoot === undefined ? {} : { outputRoot: options.outputRoot }),
    },
    message => new DocumentRenderError(message),
  )
  await mkdir(outputDir, { recursive: true })

  const htmlPath = join(outputDir, `${name}.html`)
  const pdfPath = join(outputDir, `${name}.pdf`)

  const brandPath = resolveBrandPath(input, cwd)
  const fromConfig = loadBrandFromPath(brandPath)
  const brand = mergeBrand(input.brand, fromConfig)

  let html = readTemplateHtml(input.template)
  html = injectBrandCss(html, buildBrandStyle(brand))
  const figureRoots: FigureRoots = options.workRoot === undefined ? [cwd] : [cwd, resolve(cwd, options.workRoot)]
  const drafted = await resolveDraft(html, input, figureRoots, warnings)
  html = drafted.html
  if (drafted.skippedIds.length > 0) {
    warnings.push(`以下 section id 未命中模板，内容已忽略: ${drafted.skippedIds.join(', ')}`)
  }
  html = foldDraftSections(html, input, warnings)
  // 段落编号由模板通过 data-paragraph-numbering 声明；引擎把编号写成字面文本，
  // 使 PDF 与下游 HTML→docx 转制读到同一串字符。
  const numbering = applyParagraphNumbering(html)
  html = numbering.html
  if (numbering.declarations > 0 && numbering.numbered === 0) {
    warnings.push(`段落编号未生效：模板声明了 ${numbering.declarations} 处段落编号，但没有写入任何编号（检查 data-paragraph-numbering 的形态、闭合标签与可编号段落）`)
  }
  // 内部记录模板（内部无效分析意见）正是内部评估与待办的存放处，只做章节编号检查。
  const complianceScope = isInternalRecordTemplate(input.template) ? 'internal-record' : 'external-filing'
  for (const issue of checkDocumentCompliance(html, complianceScope)) {
    warnings.push(issue.message)
  }

  const stageDir = await mkdtemp(join(outputDir, '.dsh-render-stage-'))
  const stagedHtmlPath = join(stageDir, `${name}.html`)
  const stagedPdfPath = join(stageDir, `${name}.pdf`)
  try {
    await writeFileAtomic(stagedHtmlPath, html, { mode: 0o644 })
    const stagedHtml = await readFile(stagedHtmlPath, 'utf8')
    if (stagedHtml !== html) {
      throw new DocumentRenderError('HTML 暂存文件读回与渲染内容不一致')
    }

    const format: RenderFormat = input.format ?? 'both'
    let renderedPdfPath: string | undefined
    let pdfBytes: Uint8Array | undefined
    let pdfError: string | undefined
    let pageCount: number | undefined
    if (format === 'pdf' || format === 'both') {
      const pdfResult = await renderPdf(
        options.subprocess,
        stagedHtmlPath,
        stagedPdfPath,
        {
          ...(options.chromePath !== undefined ? { chromePath: options.chromePath } : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
          pdfTimeoutMs: options.pdfTimeoutMs ?? DEFAULT_PDF_TIMEOUT_MS,
        },
      )
      if (pdfResult.ok) {
        let stampedCount: number | undefined
        if (complianceScope === 'external-filing') {
          // 表单模板自带「第 N 页 共 M 页」页脚：只读页数回填 HTML，不再叠加 N/M。
          const stamped = await stampPdfPageNumbers(pdfResult.path, { stamp: !isFormTemplateId(input.template) })
          if (stamped.ok) {
            stampedCount = stamped.pageCount
            if (isFormTemplateId(input.template)) {
              const templatePages = countTemplatePages(html)
              if (templatePages !== stamped.pageCount) {
                warnings.push(`模板页数（${templatePages}）与 PDF 页数（${stamped.pageCount}）不一致：表单模板每页固定 297mm 高，内容超出会被裁切或产生额外页，检查内容长度与模板分页`)
              }
            }
          } else {
            warnings.push(`PDF 页码未写入，HTML 总页数未回填：${stamped.error}`)
          }
        }
        // 读取实际暂存 PDF，确认文件非空且带 PDF 头后再回填 HTML 并发布。
        try {
          const bytes = await readFile(pdfResult.path)
          if (bytes.byteLength === 0 || Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') {
            throw new DocumentRenderError('PDF 暂存文件缺少 PDF 文件头或为空')
          }
          pdfBytes = bytes
          renderedPdfPath = pdfPath
          if (stampedCount !== undefined) {
            pageCount = stampedCount
            const updated = backfillPageCount(html, stampedCount)
            if (updated !== html) {
              html = updated
              await writeFileAtomic(stagedHtmlPath, html, { mode: 0o644 })
            }
          }
        } catch (error) {
          pdfError = `PDF 暂存文件验证失败：${String(error)}`
        }
      } else {
        pdfError = pdfResult.error
        if (hasPageTotalPlaceholder(html)) warnings.push('HTML 总页数未回填：未生成 PDF')
      }
    } else if (hasPageTotalPlaceholder(html)) {
      warnings.push('HTML 总页数未回填：未生成 PDF')
    }
    // 读取回填后的实际暂存 HTML；确认与即将提交的正文一致。
    const finalHtml = await readFile(stagedHtmlPath, 'utf8')
    if (finalHtml !== html) {
      throw new DocumentRenderError('HTML 暂存文件读回与回填后内容不一致')
    }
    // 发布顺序：先 PDF 后 HTML（HTML 作为主交付最后原子替换）；全部使用同目录临时件原子替换。
    // PDF 未产出时移除同名旧 PDF，避免新 HTML 与上一轮 PDF 混配。
    if (pdfBytes !== undefined) {
      await writeFileAtomic(pdfPath, pdfBytes, { mode: 0o644 })
    } else if (format === 'pdf' || format === 'both') {
      await rm(pdfPath, { force: true })
    }
    await writeFileAtomic(htmlPath, finalHtml, { mode: 0o644 })

    const result: DocumentRenderResult = { htmlPath, warnings }
    if (renderedPdfPath !== undefined) result.pdfPath = renderedPdfPath
    if (pageCount !== undefined) result.pageCount = pageCount
    if (pdfError !== undefined) result.pdfError = pdfError
    return result
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      // 渲染结果的错误优先；清理失败不掩盖主结果。
      void cleanupError
    })
  }
}
