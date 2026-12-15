/**
 * 模板解析：定位 assets/templates/patent/<template>/assets/template.html。
 *
 * 资产随包分发在包根 assets/ 下；本模块在源码（src/document/）与打包产物
 * （lib/index.js）两种执行位置下用 import.meta.url 探测两个相对深度，
 * 返回持有 manifest.json 的那个目录。
 * @module @deepseek-ai/dsh-patent-document/document/templateResolver
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DocumentRenderError } from './errors.ts'
import type { DocumentTemplateId } from './types.ts'

/**
 * 定位模板系统根目录（随包分发的 assets/templates/patent）。
 * @returns 持有 manifest.json 的绝对目录路径。
 */
export function getTemplateRoot(): string {
  // 源码执行位置（src/document/）与打包执行位置（lib/）到包根的深度不同，
  // 逐一探测并取第一个存在 manifest.json 的候选。
  const candidates = [
    new URL('../../assets/templates/patent', import.meta.url),
    new URL('../assets/templates/patent', import.meta.url),
  ] as const
  for (const candidate of candidates) {
    const resolved = fileURLToPath(candidate)
    if (existsSync(join(resolved, 'manifest.json'))) return resolved
  }
  // 数组字面量恒有两个候选，缺省取第一个。
  return fileURLToPath(candidates[0])
}

/**
 * manifest.json 的模板清单。渲染器只读 `templates` 与 `internalRecords`；`renders` / `page`
 * 没有消费者，不再声明。字段不再全可选，结构不对在解析处就报错。
 */
type TemplateManifest = {
  /** 已声明模板 id（冻结只读，防止调用方改动共享缓存）。 */
  readonly templates: readonly string[]
  /**
   * 记录内部工作内容的模板：成功概率分档、缺口汇总、引用核验记录等只在此类模板中出现，
   * 对外文书的合规检查因此按模板分流（见 documentCompliance 的检查范围）。
   * 冻结只读，防止调用方改动共享缓存。
   */
  readonly internalRecords: readonly string[]
}

let manifestCache: TemplateManifest | undefined
let manifestCachePath: string | undefined

/**
 * 读取并缓存模板系统 manifest.json。
 * 同一路径复用同一个冻结实例，调用方无法通过返回值改动共享缓存。
 * @returns 解析后的只读 manifest 对象。
 */
export function readTemplateManifest(): TemplateManifest {
  const root = getTemplateRoot()
  const path = join(root, 'manifest.json')
  if (manifestCache !== undefined && manifestCachePath === path) return manifestCache
  const raw = readFileSync(path, 'utf8')
  manifestCache = parseTemplateManifest(raw, path)
  manifestCachePath = path
  return manifestCache
}

/**
 * 解析并校验 manifest.json；结构不对时报错指向该文件，而不是把「未知模板（可用: 无）」
 * 当成模板名问题。
 * @param raw - manifest.json 文本。
 * @param path - 文件绝对路径，用于报错定位。
 * @returns 校验后的 manifest。
 */
function parseTemplateManifest(raw: string, path: string): TemplateManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    // JSON.parse 只抛 SyntaxError，String() 保留它的名称与消息。
    throw new DocumentRenderError(`${path}: manifest.json 不是合法 JSON（${String(error)}）`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DocumentRenderError(`${path}: manifest.json 不是 JSON 对象`)
  }
  const templates = (parsed as Record<string, unknown>).templates
  if (!isStringArray(templates)) {
    throw new DocumentRenderError(`${path}: manifest.json 的 templates 必须是字符串数组`)
  }
  const internalRecords = (parsed as Record<string, unknown>).internalRecords
  if (!isStringArray(internalRecords)) {
    throw new DocumentRenderError(`${path}: manifest.json 的 internalRecords 必须是字符串数组`)
  }
  // 内部记录模板必须是已声明模板：拼错一个名字会让合规检查静默按对外文书处理该模板。
  const unknown = internalRecords.filter(id => !templates.includes(id))
  if (unknown.length > 0) {
    throw new DocumentRenderError(
      `${path}: manifest.json 的 internalRecords 含未声明的模板 ${unknown.join('、')}`,
    )
  }
  return Object.freeze({
    templates: Object.freeze([...templates]),
    internalRecords: Object.freeze([...internalRecords]),
  })
}

/**
 * 该模板是否承载内部工作记录（成功概率分档、缺口汇总、引用核验记录等）。
 * 对外文书不得含内部工作记录；检查器据此对这类模板放宽内部用语检查。
 * @param template - 模板 id。
 * @returns 该模板是否记录内部工作内容。
 */
export function isInternalRecordTemplate(template: string): boolean {
  return readTemplateManifest().internalRecords.includes(template)
}

/**
 * 判断值是否为字符串数组。
 * @param value - 待判定的值。
 * @returns 值是否为字符串数组。
 */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * 验证模板 id 并定位其 HTML 文件。
 * @param template - 受支持的模板 id。
 * @returns 模板根目录与模板 HTML 绝对路径。
 */
export function resolveTemplate(template: DocumentTemplateId): { root: string; htmlPath: string } {
  const root = getTemplateRoot()
  const manifest = readTemplateManifest()
  const available = manifest.templates
  if (!available.includes(template)) {
    throw new DocumentRenderError(`未知模板 "${template}"（可用: ${available.join(', ') || '无'}）`)
  }
  const htmlPath = join(root, template, 'assets', 'template.html')
  if (!existsSync(htmlPath)) {
    throw new Error(`模板 HTML 缺失: ${htmlPath}`)
  }
  return { root, htmlPath }
}

/**
 * 读取模板原始 HTML。
 * @param template - 受支持的模板 id。
 * @returns 模板 HTML 文本。
 */
export function readTemplateHtml(template: DocumentTemplateId): string {
  const { htmlPath } = resolveTemplate(template)
  return readFileSync(htmlPath, 'utf8')
}
