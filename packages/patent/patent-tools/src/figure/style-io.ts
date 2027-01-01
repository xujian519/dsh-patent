/**
 * 体例文件的读取与配置注入。
 *
 * `style.ts` 只做纯解析与合并；本模块负责目录遍历、YAML 解析、`<office>.yml`
 * 选择与案级文件读取，并把失败统一成带文件名的 `StyleError`。拆成独立模块是
 * 为了让 `wiring.ts` 保持组合根规模，同时让体例 IO 可以在临时目录里直接测试。
 * @module @deepseek-ai/dsh-patent-tools/figure/style-io
 */

import { readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { errorMessage } from '@deepseek-ai/dsh-value'
import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { resolveDrawingStyle, resolveOfficeLeaderStyle, StyleError } from './style.ts'
import type { StyleLayer } from './style.ts'
import type { DrawingStyle, ResolvedStyle } from './drawing-style.ts'
import type { TargetOffice } from './office-profile.ts'
import type { Config } from '../config.ts'

/** 所级体例目录的默认相对路径（相对工作区根）。 */
export const DEFAULT_FIGURE_STYLE_DIR = 'data/figure-styles'

/**
 * 解析所级体例目录。
 * @param config - 插件配置。
 * @param workspaceRoot - 部署发布的工作区根；缺省时只有显式绝对路径可用。
 * @returns 绝对目录；缺省目录且没有工作区根时 undefined。
 * @throws PatentToolError `setup_required` 当显式相对路径没有工作区根时。
 */
export function resolveFigureStyleDir(config: Config, workspaceRoot: string | undefined): string | undefined {
  if (config.figureStyleDir === undefined) {
    return workspaceRoot === undefined ? undefined : resolve(workspaceRoot, DEFAULT_FIGURE_STYLE_DIR)
  }
  if (isAbsolute(config.figureStyleDir)) return config.figureStyleDir
  if (workspaceRoot === undefined) {
    throw new PatentToolError(
      'setup_required',
      '未配置 figureStyleDir 的绝对路径，且部署没有工作区根（sandboxPolicy.workspaceRoot）。不会写入进程目录。',
      { path: 'figureStyleDir' },
    )
  }
  return resolve(workspaceRoot, config.figureStyleDir)
}

/** 所级体例目录加载选项。 */
export type FigureStyleLoadOptions = {
  /** 显式配置的目录不可读时失败；缺省目录不存在时返回空列表。 */
  readonly required?: boolean
}

/**
 * 读取目录内所有 YAML 体例文件。
 * @param dir - 所级体例目录。
 * @param options - 目录缺失时的行为。
 * @returns 文件路径与解析后的原始值；按文件名排序。
 * @throws StyleError 目录不可读或 YAML 解析失败时。
 */
export async function loadFigureStyleLayers(
  dir: string,
  options: FigureStyleLoadOptions = {},
): Promise<readonly StyleLayer[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (options.required !== true && (error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new StyleError('style_invalid_document', dir, undefined, `体例目录不可读：${errorMessage(error)}`)
  }
  const files = entries
    .filter(entry => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map(entry => join(dir, entry.name))
    .sort()
  return Promise.all(files.map(file => readStyleLayerFile(file)))
}

/**
 * 解析一份体例文件为待合并的层。
 * @param file - 体例文件绝对路径。
 * @returns 文件路径与 YAML 原始值。
 * @throws StyleError 文件不可读或 YAML 解析失败时。
 */
async function readStyleLayerFile(file: string): Promise<StyleLayer> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    throw new StyleError('style_invalid_document', file, undefined, `体例文件不可读：${errorMessage(error)}`)
  }
  let value: unknown
  try {
    value = parseYaml(text)
  } catch (error) {
    throw new StyleError('style_invalid_document', file, undefined, `YAML 解析失败：${errorMessage(error)}`)
  }
  return { file, value }
}

/**
 * 从目录中选出目标法域的所级基准（`<office>.yml` 或 `<office>.yaml`）。
 * @param layers - 目录内全部体例文件。
 * @param office - 目标法域。
 * @returns 所级基准；目录没有该法域文件时 undefined。
 * @throws StyleError 同一法域有两个文件时。
 */
function selectOfficeLayer(layers: readonly StyleLayer[], office: TargetOffice): StyleLayer | undefined {
  const candidates = layers.filter((layer) => {
    const name = basename(layer.file).toLowerCase()
    return name === `${office}.yml` || name === `${office}.yaml`
  })
  if (candidates.length > 1) {
    throw new StyleError(
      'style_duplicate_identity',
      (candidates[1] as StyleLayer).file,
      'office',
      `同一法域只能有一个所级体例文件：${candidates.map(layer => layer.file).join('、')}`,
    )
  }
  return candidates[0]
}

/** 按部署配置读取到的所级体例。 */
type ConfiguredOfficeLayers = {
  readonly layers: readonly StyleLayer[]
  readonly officeLayer: StyleLayer | undefined
}

/** 读取所级体例目录并选出目标法域；配置化解析的入口共用。 */
async function loadConfiguredOfficeLayers(
  config: Config,
  workspaceRoot: string | undefined,
  office: TargetOffice,
): Promise<ConfiguredOfficeLayers> {
  const dir = resolveFigureStyleDir(config, workspaceRoot)
  const layers = dir === undefined
    ? []
    : await loadFigureStyleLayers(dir, { required: config.figureStyleDir !== undefined })
  return { layers, officeLayer: selectOfficeLayer(layers, office) }
}

/** 按部署配置解析一幅图的体例。 */
export type ConfiguredFigureStyleRequest = {
  readonly config: Config
  /** 部署发布的工作区根；用于解析相对体例目录。 */
  readonly workspaceRoot: string | undefined
  readonly office: TargetOffice
  readonly typeId: DrawingTypeId
  /** 案级体例文件；缺省不用案级覆盖。 */
  readonly caseStyleFile?: string
}

/**
 * 读取所级体例的纸面净距下限（`leader.paperGapMinMm`）。
 *
 * `leader` 是所级块，与图型无关；借一个已注册图型的默认层走同一条
 * `extends` 与字段校验路径，只取回该值。
 * @param request - 配置、工作区根与目标法域。
 * @returns 纸面净距下限（毫米）；未设置时 undefined。
 * @throws StyleError 体例文件非法时。
 */
export async function resolveConfiguredPaperGapMinMm(
  request: Omit<ConfiguredFigureStyleRequest, 'typeId' | 'caseStyleFile'>,
): Promise<number | undefined> {
  const resolved = await resolveConfiguredFigureStyle({ ...request, typeId: 'mechanical.section' })
  return resolved.style.leader.paperGapMinMm
}

/**
 * 读取所级与案级体例文件并解析成一幅图的有效体例。
 * @param request - 配置、工作区根、法域、图型与可选的案级文件。
 * @returns 合并后的体例、继承链、摘要与案级覆盖项。
 * @throws StyleError 体例未知字段、非法取值、跨法域／循环继承或低于法域下限时。
 * @throws PatentToolError `setup_required` 当相对体例目录没有工作区根时。
 */
export async function resolveConfiguredFigureStyle(request: ConfiguredFigureStyleRequest): Promise<ResolvedStyle> {
  const { layers, officeLayer } = await loadConfiguredOfficeLayers(
    request.config,
    request.workspaceRoot,
    request.office,
  )
  const caseLayer = request.caseStyleFile === undefined
    ? undefined
    : await readStyleLayerFile(request.caseStyleFile)
  return resolveDrawingStyle({
    office: request.office,
    typeId: request.typeId,
    ...(officeLayer === undefined ? {} : { officeLayer }),
    ...(caseLayer === undefined ? {} : { caseLayer }),
    catalog: layers,
  })
}

/**
 * 读取所级体例并只解析引线策略。
 *
 * 供没有图型上下文的手动标注使用；所级 `types` 的单图型覆盖不参与解析。
 * @param request - 配置、工作区根与目标法域。
 * @returns 该法域的引线放置策略。
 * @throws PatentToolError `setup_required` 当相对体例目录没有工作区根时。
 * @throws StyleError 体例文件不可读、字段非法或跨法域时。
 */
export async function resolveConfiguredLeaderStyle(request: {
  readonly config: Config
  readonly workspaceRoot: string | undefined
  readonly office: TargetOffice
}): Promise<DrawingStyle['leader']> {
  const { layers, officeLayer } = await loadConfiguredOfficeLayers(
    request.config,
    request.workspaceRoot,
    request.office,
  )
  return resolveOfficeLeaderStyle({
    office: request.office,
    ...(officeLayer === undefined ? {} : { officeLayer }),
    catalog: layers,
  })
}

/**
 * 体例错误 → 工具错误：文件不可读或 YAML 非法归 `setup_required`，字段与取值错误
 * 归 `invalid_tool_input`。
 * @param error - 解析或读取体例时的分类错误。
 * @param tool - 工具名，写入 `PatentToolError.details.tool`。
 * @returns 可直接抛出的工具错误。
 */
export function styleErrorToolError(
  error: StyleError,
  tool: 'generate_patent_figure' | 'generate_structure_figure' | 'add_patent_figure_references' | 'draft_patent_figure',
): PatentToolError {
  const code = error.code === 'style_invalid_document' ? 'setup_required' : 'invalid_tool_input'
  return new PatentToolError(code, `体例解析失败：${error.message}`, { tool })
}

/**
 * 工具侧体例解析：把体例文件的 `StyleError` 映射成带工具归属的 `PatentToolError`。
 *
 * 体例文件是部署配置，模型无法在本轮修正；不可读或 YAML 非法归 `setup_required`，
 * 字段、取值与白名单错误归 `invalid_tool_input`。调用方按工具名区分来源。
 * @param request - 配置、工作区根、法域、图型与可选的案级文件。
 * @param tool - 工具名，写入 `PatentToolError.details.tool`。
 * @returns 合并后的体例、继承链、摘要与案级覆盖项。
 * @throws PatentToolError 体例文件缺失、不可读或字段非法时。
 */
export async function resolveToolFigureStyle(
  request: ConfiguredFigureStyleRequest,
  tool: 'generate_patent_figure' | 'generate_structure_figure' | 'add_patent_figure_references' | 'draft_patent_figure',
): Promise<ResolvedStyle> {
  try {
    return await resolveConfiguredFigureStyle(request)
  } catch (error) {
    if (!(error instanceof StyleError)) throw error
    throw styleErrorToolError(error, tool)
  }
}
