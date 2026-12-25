/**
 * 官方转换案卷包读取：支持目录与 zip、统一根目录剥离、List.xml 核对、版本识别、
 * 四书解析、图片引用解析与资源完整性检查。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/package
 */

import { errorMessage } from '@deepseek-ai/dsh-value'
import { createHash } from 'node:crypto'
import { lstat, readdir, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { PatentFilingError } from '../../types.ts'
import type { ElectronicFilingIssue, ElectronicImageReference } from '../../types.ts'
import { readFileBounded, BoundedReadTooLargeError } from '../bounded-read.ts'
import { unzipBounded, BoundedZipLimitError } from '../bounded-zip.ts'
import { inspectImageBytes } from '../image-digest.ts'
import {
  parseAbstractBook,
  parseClaimsBook,
  parseDescriptionBook,
  parseDrawingsBook,
  parseRequestBook,
  type BookParseContext,
  type ParsedElectronicPackage,
  type ParsedRequestBook,
} from './parse-books.ts'
import {
  ELECTRONIC_FILING_BOOKS,
  ELECTRONIC_FILING_REQUEST_BOOKS,
  ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK,
  ELECTRONIC_FILING_STANDARD,
  ELECTRONIC_FILING_STANDARD_VERSION,
} from './standard.ts'
import { childElements, decodeXmlBytes, parseXmlDocument, type XmlDocument } from './xml.ts'

/** 案卷包读取限制，避免压缩炸弹或异常包耗尽资源。 */
export const ELECTRONIC_PACKAGE_LIMITS = {
  maxArchiveBytes: 64 * 1024 * 1024,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxEntries: 4096,
  maxXmlBytes: 8 * 1024 * 1024,
} as const

/** 允许出现在包内的官方文件编码集合。 */
const KNOWN_BOOK_CODES = new Set<string>([
  ...ELECTRONIC_FILING_BOOKS.map(book => book.code),
  ...ELECTRONIC_FILING_REQUEST_BOOKS,
  ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK,
])

/** 统一为 POSIX 相对路径并拒绝越界路径。 */
function normalizeEntryName(name: string): string {
  const normalized = name.replaceAll('\\', '/').replace(/^\.\/+/u, '')
  if (normalized === '' || normalized.startsWith('/')) {
    throw new PatentFilingError(`案卷包文件名不合法：${JSON.stringify(name)}`, 'filing_electronic_package_invalid')
  }
  const parts = normalized.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) {
    throw new PatentFilingError(`案卷包文件名含越界片段：${JSON.stringify(name)}`, 'filing_electronic_package_invalid')
  }
  return parts.join('/')
}

/** 若所有条目共享同一个非文件编码根目录，则剥离该根目录。 */
function stripCommonRoot(entries: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const names = [...entries.keys()]
  if (names.length === 0) return entries
  const firstSegments = new Set(names.map(name => name.split('/')[0] as string))
  if (firstSegments.size !== 1) return entries
  const root = [...firstSegments][0]
  if (root === undefined || KNOWN_BOOK_CODES.has(root) || root.toLowerCase() === 'list.xml') return entries
  if (!names.every(name => name.includes('/'))) return entries
  const stripped = new Map<string, Uint8Array>()
  for (const [name, bytes] of entries) stripped.set(name.slice(root.length + 1), bytes)
  return stripped
}

/** 从 zip 字节读取案卷包条目并执行大小限制。 */
function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  let raw: Record<string, Uint8Array>
  try {
    raw = unzipBounded(bytes, ELECTRONIC_PACKAGE_LIMITS)
  } catch (error) {
    if (error instanceof BoundedZipLimitError) {
      throw new PatentFilingError(
        `案卷包超过读取限制（${error.entryName}，${String(error.actual)} > ${String(error.limit)}）`,
        'filing_electronic_package_too_large',
        { cause: error },
      )
    }
    throw error
  }
  const entries = new Map<string, Uint8Array>()
  for (const [name, content] of Object.entries(raw)) {
    const normalized = normalizeEntryName(name)
    if (entries.has(normalized)) {
      throw new PatentFilingError(`案卷包存在重复路径：${normalized}`, 'filing_electronic_package_invalid')
    }
    entries.set(normalized, content)
  }
  return stripCommonRoot(entries)
}
/**
 * Read one directory package entry through the bounded reader, mapping limit
 * and I/O failures to stable package error codes.
 * @param path - entry path.
 * @param rel - package-relative entry name for messages.
 * @param limit - maximum entry bytes allowed for this read.
 * @param signal - optional cancellation signal.
 * @returns the entry bytes.
 */
export async function readPackageEntryFile(
  path: string,
  rel: string,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  try {
    return new Uint8Array(await readFileBounded(path, limit, signal))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof BoundedReadTooLargeError) {
      throw new PatentFilingError(`案卷包超过读取限制：${rel}`, 'filing_electronic_package_too_large', { cause: error })
    }
    throw new PatentFilingError(`无法读取案卷包条目 ${rel}：${errorMessage(error)}`, 'filing_electronic_package_invalid', { cause: error })
  }
}

/** 从目录递归读取案卷包条目；拒绝符号链接与越界路径。 */
async function readDirectoryEntries(root: string, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  const entries = new Map<string, Uint8Array>()
  let count = 0
  let total = 0
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const children = await readdir(dir, { withFileTypes: true })
    for (const child of children) {
      const full = join(dir, child.name)
      const rel = prefix === '' ? child.name : `${prefix}/${child.name}`
      const info = await lstat(full)
      if (info.isSymbolicLink()) {
        throw new PatentFilingError(`案卷包不接受符号链接：${rel}`, 'filing_electronic_package_invalid')
      }
      if (info.isDirectory()) {
        await walk(full, normalizeEntryName(rel))
        continue
      }
      /* v8 ignore next -- 非普通文件（FIFO/设备）不参与案卷包内容 */
      if (!info.isFile()) continue
      if (count >= ELECTRONIC_PACKAGE_LIMITS.maxEntries || info.size > ELECTRONIC_PACKAGE_LIMITS.maxEntryBytes
        || total + info.size > ELECTRONIC_PACKAGE_LIMITS.maxTotalBytes) {
        throw new PatentFilingError(`案卷包超过读取限制：${rel}`, 'filing_electronic_package_too_large')
      }
      const limit = Math.min(
        ELECTRONIC_PACKAGE_LIMITS.maxEntryBytes,
        ELECTRONIC_PACKAGE_LIMITS.maxTotalBytes - total,
      )
      const bytes = await readPackageEntryFile(full, rel, limit, signal)
      count += 1
      total += bytes.byteLength
      entries.set(normalizeEntryName(rel), bytes)
    }
  }
  await walk(root, '')
  return stripCommonRoot(entries)
}
/** 读取案卷包（目录或 zip）为路径到字节的映射。 */
async function readEntries(packagePath: string, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  let info
  try {
    info = await stat(packagePath)
  } catch (error) {
    throw new PatentFilingError(
      `无法读取官方转换案卷包 ${packagePath}：${errorMessage(error)}`,
      'filing_electronic_package_invalid',
      { cause: error },
    )
  }
  if (info.isDirectory()) return readDirectoryEntries(packagePath, signal)
  if (!info.isFile()) {
    throw new PatentFilingError(`案卷包路径既不是文件也不是目录：${packagePath}`, 'filing_electronic_package_invalid')
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await readFileBounded(packagePath, ELECTRONIC_PACKAGE_LIMITS.maxArchiveBytes, signal))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof BoundedReadTooLargeError) {
      throw new PatentFilingError(
        `案卷包压缩文件超过 ${String(ELECTRONIC_PACKAGE_LIMITS.maxArchiveBytes)} 字节上限`,
        'filing_electronic_package_too_large',
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `无法读取官方转换案卷包 ${packagePath}：${errorMessage(error)}`,
      'filing_electronic_package_invalid',
      { cause: error },
    )
  }
  try {
    return readZipEntries(bytes)
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    throw new PatentFilingError(
      `案卷包不是合法 zip：${errorMessage(error)}`,
      'filing_electronic_package_invalid',
      { cause: error },
    )
  }
}
/** 计算规范包摘要：按路径排序，覆盖每个路径与文件原始字节。 */
function packageDigestOf(entries: ReadonlyMap<string, Uint8Array>): string {
  const hash = createHash('sha256')
  // Map 键互不相同，比较器不会收到相等路径。
  for (const [name, bytes] of [...entries.entries()].sort(([left], [right]) => left < right ? -1 : 1)) {
    hash.update(name, 'utf8')
    hash.update('\0')
    hash.update(bytes)
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** 记录问题。 */
function addIssue(
  issues: ElectronicFilingIssue[],
  code: string,
  message: string,
  file: string,
  node?: string,
  line?: number,
  blocking = true,
): void {
  issues.push({
    code,
    message,
    blocking,
    file,
    ...(node === undefined ? {} : { node }),
    ...(line === undefined ? {} : { line }),
  })
}

/** 读取 List.xml 并与包内条目核对。 */
function parseListXml(
  entries: ReadonlyMap<string, Uint8Array>,
  issues: ElectronicFilingIssue[],
): { readonly hasListXml: boolean; readonly version?: string } {
  const listEntry = [...entries.entries()].find(([name]) => !name.includes('/') && name.toLowerCase() === 'list.xml')
  if (listEntry === undefined) return { hasListXml: false }
  const [listName, bytes] = listEntry
  let document: XmlDocument
  try {
    document = parseXmlDocument(decodeXmlBytes(bytes))
  } catch (error) {
    addIssue(issues, 'invalid-list-xml', errorMessage(error), listName)
    return { hasListXml: true }
  }
  if (document.root.name !== 'data-bus') {
    addIssue(issues, 'list-root-unexpected', `List.xml 根元素应为 data-bus，实际为 ${document.root.name}`, listName, 'data-bus', document.root.line)
    return { hasListXml: true }
  }
  const packageInfo = childElements(document.root, 'WENJIANBYSXX')[0]
  if (packageInfo === undefined) {
    addIssue(issues, 'list-package-info-missing', 'List.xml 缺少 WENJIANBYSXX', listName, 'data-bus', document.root.line)
    return { hasListXml: true }
  }
  const entriesEl = childElements(packageInfo, 'BAONEIWJXX')
  const header = childElements(packageInfo, 'BAOTOUXX')[0]
  if (header !== undefined) {
    const countEl = childElements(header, 'WENJIANGS')[0]
    const declaredCountText = countEl?.children
      .filter(child => child.type === 'text')
      .map(child => child.text)
      .join('')
      .trim()
    if (countEl !== undefined && declaredCountText !== undefined && Number(declaredCountText) !== entriesEl.length) {
      addIssue(
        issues,
        'list-file-count-mismatch',
        `List.xml 声明文件数 ${declaredCountText}，实际条目 ${String(entriesEl.length)}`,
        listName,
        'data-bus/WENJIANBYSXX/BAOTOUXX/WENJIANGS',
        countEl.line,
      )
    }
  }
  const declared = new Set<string>()
  let version: string | undefined
  for (const entry of entriesEl) {
    const pathText = childElements(entry, 'XIANGDUILJ')[0]?.children
      .filter(child => child.type === 'text')
      .map(child => child.text)
      .join('')
      .trim()
    if (pathText === undefined || pathText === '') {
      addIssue(issues, 'list-path-missing', 'List.xml 文件条目缺少 XIANGDUILJ', listName, 'BAONEIWJXX', entry.line)
      continue
    }
    let normalized: string
    try {
      normalized = normalizeEntryName(pathText.replaceAll('\\', '/'))
    } catch (error) {
      addIssue(
        issues,
        'list-path-invalid',
        errorMessage(error),
        listName,
        'BAONEIWJXX/XIANGDUILJ',
        entry.line,
      )
      continue
    }
    declared.add(normalized)
    if (!entries.has(normalized)) {
      addIssue(issues, 'list-resource-missing', `List.xml 声明的文件不存在：${normalized}`, listName, 'BAONEIWJXX/XIANGDUILJ', entry.line)
    }
    const fileNameText = childElements(entry, 'WENJIANBZ')[0]?.children
      .filter(child => child.type === 'text')
      .map(child => child.text)
      .join('')
      .trim()
    if (fileNameText !== undefined && fileNameText !== '' && fileNameText !== posix.basename(normalized)) {
      addIssue(
        issues,
        'list-file-name-mismatch',
        `List.xml 文件名 ${fileNameText} 与相对路径 ${normalized} 不一致`,
        listName,
        'BAONEIWJXX/WENJIANBZ',
        entry.line,
      )
    }
    const versionText = childElements(entry, 'DTDVersion')[0]?.children
      .filter(child => child.type === 'text')
      .map(child => child.text)
      .join('')
      .trim()
    if (versionText !== undefined && versionText !== '') {
      if (versionText === ELECTRONIC_FILING_STANDARD_VERSION) version = versionText
      else addIssue(issues, 'unknown-standard-version', `List.xml 声明未知 DTDVersion=${versionText}`, listName, 'BAONEIWJXX/DTDVersion', entry.line)
    }
  }
  for (const name of entries.keys()) {
    if (!name.toLowerCase().endsWith('.xml') || name.toLowerCase() === 'list.xml') continue
    if (!declared.has(name)) {
      addIssue(issues, 'list-file-undeclared', `List.xml 未声明案卷包内 XML 文件 ${name}`, listName)
    }
  }
  return { hasListXml: true, ...(version === undefined ? {} : { version }) }
}

/** 从 XML 的 DOCTYPE 或根元素 dtd-version 判断标准版本。 */
function detectStandardVersion(document: XmlDocument, file: string, issues: ElectronicFilingIssue[]): string | undefined {
  const declared = document.root.attributes['dtd-version']
  if (declared !== undefined && declared !== '') {
    if (declared === ELECTRONIC_FILING_STANDARD_VERSION) return declared
    addIssue(issues, 'unknown-standard-version', `未知 dtd-version=${declared}`, file, document.root.name, document.root.line)
    return undefined
  }
  if (document.doctype !== undefined && document.doctype.includes('cn-application-body-20080416')) {
    return ELECTRONIC_FILING_STANDARD_VERSION
  }
  addIssue(issues, 'unknown-standard-version', '无法确认标准版本：缺少 doctype 或 dtd-version', file, document.root.name, document.root.line)
  return undefined
}

/** 解析相对图片路径并拒绝越界。 */
function resolveImageEntry(bookDir: string, file: string): string | undefined {
  if (file.startsWith('/') || file.includes('\\') || file.includes('\0')) return undefined
  if (file.split('/').some(part => part === '' || part === '.' || part === '..')) return undefined
  return posix.normalize(posix.join(bookDir, file))
}

/** 检查图片格式签名与声明是否一致。 */
function formatMatches(declaredFormat: string, bytes: Uint8Array): boolean {
  if (declaredFormat === 'jpg') return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8
  if (declaredFormat === 'tif') {
    return bytes.length >= 4 && (
      (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
      || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
    )
  }
  return declaredFormat === 'st33' || declaredFormat === 'st35'
}

/** 图片扩展名集合。 */
const IMAGE_EXTENSIONS = /\.(?:jpe?g|tiff?|png|st33|st35)$/iu

/** 构造图片登记器：解析相对引用、读取内容身份并检查格式与尺寸上限。 */
function createImageRegistrar(
  entries: ReadonlyMap<string, Uint8Array>,
  issues: ElectronicFilingIssue[],
  parsedImages: ElectronicImageReference[],
  referencedPaths: Set<string>,
): BookParseContext['registerImage'] {
  return (input) => {
    const xmlDir = input.book
    const resolved = resolveImageEntry(xmlDir, input.file)
    const entryPath = resolved ?? `${xmlDir}/${input.file}`
    const referenceBase = {
      book: input.book,
      file: input.file,
      entryPath,
      node: input.node,
      line: input.line,
      declaredFormat: input.declaredFormat,
      ...(input.widthMm === undefined ? {} : { widthMm: input.widthMm }),
      ...(input.heightMm === undefined ? {} : { heightMm: input.heightMm }),
      ...(input.figureNumber === undefined ? {} : { figureNumber: input.figureNumber }),
    }
    if (resolved === undefined) {
      addIssue(issues, 'image-path-invalid', `图片路径越出书目录或含非法片段：${input.file}`, `${input.book}/${input.book}.xml`, input.node, input.line)
      const missing: ElectronicImageReference = { ...referenceBase }
      parsedImages.push(missing)
      return missing
    }
    referencedPaths.add(entryPath)
    const bytes = entries.get(entryPath)
    if (bytes === undefined) {
      addIssue(issues, 'missing-image', `XML 引用的图片不存在：${entryPath}`, `${input.book}/${input.book}.xml`, input.node, input.line)
      const missing: ElectronicImageReference = { ...referenceBase }
      parsedImages.push(missing)
      return missing
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const image = inspectImageBytes(bytes)
    if (!formatMatches(input.declaredFormat, bytes)) {
      addIssue(issues, 'image-format-mismatch', `声明 img-format=${input.declaredFormat} 与实际图片字节不符：${entryPath}`, `${input.book}/${input.book}.xml`, input.node, input.line)
    }
    if (input.declaredFormat === 'st33' || input.declaredFormat === 'st35') {
      addIssue(
        issues,
        'image-format-unverified',
        `声明 img-format=${input.declaredFormat} 没有可核验的文件签名，无法确认图片内容与格式：${entryPath}`,
        `${input.book}/${input.book}.xml`,
        input.node,
        input.line,
      )
    }
    if (bytes.byteLength > ELECTRONIC_FILING_STANDARD.images.maxBytes) {
      addIssue(issues, 'image-too-large', `图片 ${entryPath} 超过 30 MiB 上限`, `${input.book}/${input.book}.xml`, input.node, input.line)
    }
    if (
      (input.widthMm ?? 0) > ELECTRONIC_FILING_STANDARD.images.maxWidthMm
      || (input.heightMm ?? 0) > ELECTRONIC_FILING_STANDARD.images.maxHeightMm
    ) {
      addIssue(issues, 'image-dimensions-exceed-limit', `图片 ${entryPath} 声明尺寸超过 165×245 mm 上限`, `${input.book}/${input.book}.xml`, input.node, input.line)
    }
    const reference: ElectronicImageReference = { ...referenceBase, sha256, image }
    parsedImages.push(reference)
    return reference
  }
}

/** 解析单书 XML；超限或语法错误记问题并返回 undefined。 */
function parseBookDocument(
  issues: ElectronicFilingIssue[],
  file: string,
  bytes: Uint8Array,
): XmlDocument | undefined {
  if (bytes.byteLength > ELECTRONIC_PACKAGE_LIMITS.maxXmlBytes) {
    addIssue(issues, 'xml-too-large', `XML 超过 ${String(ELECTRONIC_PACKAGE_LIMITS.maxXmlBytes)} 字节上限`, file)
    return undefined
  }
  try {
    return parseXmlDocument(decodeXmlBytes(bytes))
  } catch (error) {
    addIssue(issues, 'invalid-xml', errorMessage(error), file)
    return undefined
  }
}

/** 校验 `cn-application-body` 根元素与固定属性。 */
function validateRoot(issues: ElectronicFilingIssue[], document: XmlDocument, file: string): void {
  if (document.root.name !== 'cn-application-body') {
    addIssue(issues, 'root-unexpected', `根元素应为 cn-application-body，实际为 ${document.root.name}`, file, document.root.name, document.root.line)
  }
  if ((document.root.attributes['lang'] ?? '').trim() !== 'zh') {
    addIssue(issues, 'standard-attribute-mismatch', 'cn-application-body 的 lang 应为 zh', file, document.root.name, document.root.line)
  }
  if ((document.root.attributes['country'] ?? '').trim().toUpperCase() !== 'CN') {
    addIssue(issues, 'standard-attribute-mismatch', 'cn-application-body 的 country 应为 CN', file, document.root.name, document.root.line)
  }
}

/** 校验单书顶层只包含允许的章节元素。 */
function validateBookChildren(
  issues: ElectronicFilingIssue[],
  document: XmlDocument,
  file: string,
  allowed: readonly string[],
): void {
  for (const child of childElements(document.root)) {
    if (!allowed.includes(child.name)) {
      addIssue(issues, 'book-child-unknown', `${file} 出现不允许的顶层元素 ${child.name}`, file, `${document.root.name}/${child.name}`, child.line)
    }
  }
}

/** 四书解析结果。 */
interface ParsedBooks {
  readonly books: Map<string, string>
  readonly claims?: ParsedElectronicPackage['claims']
  readonly description?: ParsedElectronicPackage['description']
  readonly abstract?: ParsedElectronicPackage['abstract']
  readonly drawings?: ParsedElectronicPackage['drawings']
  readonly requests: readonly ParsedRequestBook[]
  readonly standardVersion?: string
}

/** 解析四书与请求书，返回各书结构与确认的标准版本。 */
function parseBooks(
  entries: ReadonlyMap<string, Uint8Array>,
  issues: ElectronicFilingIssue[],
  registerImage: BookParseContext['registerImage'],
  initialVersion: string | undefined,
): ParsedBooks {
  let standardVersion = initialVersion
  const books = new Map<string, string>()
  let claims: ParsedElectronicPackage['claims']
  let description: ParsedElectronicPackage['description']
  let abstract: ParsedElectronicPackage['abstract']
  let drawings: ParsedElectronicPackage['drawings']
  const contextFor = (book: string): BookParseContext => ({
    book,
    file: `${book}/${book}.xml`,
    issues,
    registerImage,
  })
  for (const book of ELECTRONIC_FILING_BOOKS) {
    const file = `${book.code}/${book.code}.xml`
    const bytes = entries.get(file)
    if (bytes === undefined) {
      if (book.code !== '100003') {
        addIssue(issues, 'missing-book', `缺少必需的官方转换文件 ${file}`, file)
      }
      continue
    }
    books.set(book.code, file)
    const document = parseBookDocument(issues, file, bytes)
    if (document === undefined) continue
    validateRoot(issues, document, file)
    validateBookChildren(issues, document, file, [book.section])
    const version = detectStandardVersion(document, file, issues)
    if (version !== undefined) standardVersion = version
    const context = contextFor(book.code)
    if (book.code === '100001') claims = parseClaimsBook(document.root, context)
    else if (book.code === '100002') description = parseDescriptionBook(document.root, context)
    else if (book.code === '100003') drawings = parseDrawingsBook(document.root, context)
    else abstract = parseAbstractBook(document.root, context)
  }
  if (entries.has(`${ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK}/${ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK}.xml`)) {
    addIssue(
      issues,
      'retired-abstract-figure-book',
      '摘要附图 100005 已改为请求书指定图号，不再单独接收',
      `${ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK}/${ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK}.xml`,
    )
  }
  const requests: ParsedRequestBook[] = []
  for (const code of ELECTRONIC_FILING_REQUEST_BOOKS) {
    const file = `${code}/${code}.xml`
    const bytes = entries.get(file)
    if (bytes === undefined) continue
    books.set(code, file)
    const document = parseBookDocument(issues, file, bytes)
    if (document === undefined) continue
    requests.push(parseRequestBook(code, file, document.root, contextFor(code)))
  }
  return {
    books,
    ...(claims === undefined ? {} : { claims }),
    ...(description === undefined ? {} : { description }),
    ...(abstract === undefined ? {} : { abstract }),
    ...(drawings === undefined ? {} : { drawings }),
    requests,
    ...(standardVersion === undefined ? {} : { standardVersion }),
  }
}

/**
 * 解析案卷包全部内容。
 * @param packagePath - 案卷包目录或 zip 路径。
 * @param signal - 可选的取消信号；读取与解压期间中断。
 * @returns 解析后的四书、图片引用、包摘要与问题列表。
 */
export async function parseElectronicPackage(packagePath: string, signal?: AbortSignal): Promise<ParsedElectronicPackage> {
  const entries = await readEntries(packagePath, signal)
  const issues: ElectronicFilingIssue[] = []
  const listResult = parseListXml(entries, issues)
  const parsedImages: ElectronicImageReference[] = []
  const referencedPaths = new Set<string>()
  const registerImage = createImageRegistrar(entries, issues, parsedImages, referencedPaths)
  const parsed = parseBooks(entries, issues, registerImage, listResult.version)
  checkDuplicateImageNames(entries, issues)
  checkUnreferencedImages(entries, referencedPaths, issues)
  return {
    entries,
    packageDigest: packageDigestOf(entries),
    hasListXml: listResult.hasListXml,
    ...(parsed.standardVersion === undefined ? {} : { standardVersion: parsed.standardVersion }),
    books: parsed.books,
    ...(parsed.claims === undefined ? {} : { claims: parsed.claims }),
    ...(parsed.description === undefined ? {} : { description: parsed.description }),
    ...(parsed.abstract === undefined ? {} : { abstract: parsed.abstract }),
    ...(parsed.drawings === undefined ? {} : { drawings: parsed.drawings }),
    requests: parsed.requests,
    images: parsedImages,
    issues,
  }
}

/** 检查跨文件夹同名图片；官方常见问题要求同一案件各文件夹中图片名称保持唯一，否则预览会混用。 */
function checkDuplicateImageNames(entries: ReadonlyMap<string, Uint8Array>, issues: ElectronicFilingIssue[]): void {
  const byName = new Map<string, { first: string; paths: string[] }>()
  for (const name of entries.keys()) {
    const slash = name.lastIndexOf('/')
    if (slash < 0 || !IMAGE_EXTENSIONS.test(name)) continue
    const base = name.slice(slash + 1)
    const existing = byName.get(base)
    if (existing === undefined) byName.set(base, { first: name, paths: [name] })
    else existing.paths.push(name)
  }
  for (const [base, entry] of byName) {
    if (entry.paths.length < 2) continue
    addIssue(issues, 'duplicate-image-name', `同一案件不同文件夹中存在同名图片 ${base}：${entry.paths.join('、')}`, entry.first)
  }
}

/** 检查未被任何 XML 引用的图片文件。 */
function checkUnreferencedImages(
  entries: ReadonlyMap<string, Uint8Array>,
  referenced: ReadonlySet<string>,
  issues: ElectronicFilingIssue[],
): void {
  for (const name of entries.keys()) {
    const slash = name.indexOf('/')
    if (slash <= 0 || !IMAGE_EXTENSIONS.test(name)) continue
    if (!KNOWN_BOOK_CODES.has(name.slice(0, slash))) continue
    if (!referenced.has(name)) {
      addIssue(issues, 'unreferenced-image', `图片文件未被任何 XML 引用：${name}`, name)
    }
  }
}
