/**
 * 结构线稿/装配图模型来源解析：把载荷中的模型路径解析为可读文件并记录内容摘要。
 *
 * 摘要进入 `PdirDocument.sources` 与单图来源摘要，模型字节变化会使语义审批与
 * 旧制品失效。来源引用沿用输入中的模型路径字符串，便于与载荷和投影脚本的
 * `modelPaths` 按同一口径对齐；文件本身按调用方给的基准目录解析。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/projection-sources
 */

import { stat } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { SourceContentRef, SourceMediaType } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../../error.ts'
import { SUPPORTED_MODEL_EXTENSIONS } from '../freecad-renderer.ts'
import { hashModelFile } from '../render-reuse.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { VerifiedCadSource } from './cad-source-store.ts'

/** 模型文件解析结果：绝对路径与内容寻址来源引用。 */
export type ProjectionModelSources = {
  /** 与输入顺序一致的模型绝对路径。 */
  readonly resolvedPaths: readonly string[]
  /** 与输入顺序一致的来源引用（ref 为输入里的模型路径字符串）。 */
  readonly sources: readonly SourceContentRef[]
}

/** 按扩展名给出模型媒体类型。 */
function mediaTypeFor(path: string): SourceMediaType {
  const extension = extname(path).toLowerCase()
  if (extension === '.step' || extension === '.stp') return 'model/step'
  if (extension === '.iges' || extension === '.igs') return 'model/iges'
  return 'application/octet-stream'
}

/**
 * 从规范化图型输入中读取模型路径列表。
 *
 * 没有 `model_path`/`model_paths` 时返回 undefined（非投影图型或其他图型输入）；
 * 同时给出两者、空串或非字符串数组时返回 `invalid`，由编译阶段给出统一诊断。
 * @param figureInput - `generate_patent_figure` 写出的规范化输入。
 * @returns 模型路径列表，或 undefined；非法形状返回 `invalid`。
 */
function modelPathsOfInput(figureInput: Readonly<Record<string, JsonValue>>): readonly string[] | undefined | 'invalid' {
  const single = figureInput['model_path']
  const many = figureInput['model_paths']
  if (single !== undefined && many !== undefined) return 'invalid'
  if (single !== undefined) {
    return typeof single === 'string' && single.trim() !== '' ? [single] : 'invalid'
  }
  if (many === undefined) return undefined
  if (!Array.isArray(many)) return 'invalid'
  const paths: string[] = []
  for (const entry of many) {
    if (typeof entry !== 'string' || entry.trim() === '') return 'invalid'
    paths.push(entry)
  }
  return paths.length === 0 ? 'invalid' : paths
}

/**
 * 解析投影图型的模型文件并计算内容摘要；非投影输入返回空集合。
 * @param figureInput - 规范化图型输入。
 * @param baseDir - 相对模型路径的解析基准（会话工作目录）。
 * @param tool - 发起调用的工具名，用于错误定位。
 * @returns 模型绝对路径与来源引用；输入不是投影图型或模型形状非法时返回空集合（由编译拒绝）。
 * @throws PatentToolError 模型文件不存在、不是文件、扩展名不受支持或不可读时。
 */
export async function resolveProjectionModelSources(
  figureInput: Readonly<Record<string, JsonValue>>,
  baseDir: string,
  tool: string,
): Promise<ProjectionModelSources> {
  const paths = modelPathsOfInput(figureInput)
  if (paths === undefined || paths === 'invalid') return { resolvedPaths: [], sources: [] }
  const resolvedPaths: string[] = []
  const sources: SourceContentRef[] = []
  for (const [index, raw] of paths.entries()) {
    const field = paths.length === 1 && figureInput['model_path'] !== undefined ? 'model_path' : `model_paths[${String(index)}]`
    const absolute = resolve(baseDir, raw)
    const info = await stat(absolute).catch(() => undefined)
    if (info === undefined) {
      throw new PatentToolError('file_not_found', `${field} 不存在：${raw}`, { tool })
    }
    if (!info.isFile()) {
      throw new PatentToolError('invalid_tool_input', `${field} 不是文件：${raw}`, { tool })
    }
    if (!SUPPORTED_MODEL_EXTENSIONS.includes(extname(absolute).toLowerCase())) {
      throw new PatentToolError(
        'invalid_tool_input',
        `${field} 的格式不受支持 "${extname(absolute)}"；可选：${SUPPORTED_MODEL_EXTENSIONS.join('、')}`,
        { tool },
      )
    }
    let sha256: string
    try {
      sha256 = await hashModelFile(absolute)
    } catch (error) {
      throw new PatentToolError(
        'file_not_found',
        `${field} 不可读：${raw}：${errorMessage(error)}`,
        { tool },
      )
    }
    resolvedPaths.push(absolute)
    sources.push({ ref: raw, sha256, mediaType: mediaTypeFor(absolute) })
  }
  return { resolvedPaths, sources }
}

/**
 * 从已验证 CAS 来源取得投影路径，不读取外部 `model_path` 指向的文件字节。
 *
 * 输入中的模型路径只用于核对模型数量与顺序；实际传给 FreeCAD 的路径必须来自
 * 导入时物化的受限 CAS 文件。
 * @param verified - 已重读核验的 CAD 来源。
 * @param figureInput - 规范化图型输入。
 * @param tool - 发起调用的工具名。
 * @param explicitPaths - 调用方已解析并希望使用的路径；给定时必须与 CAS 路径逐项相同。
 * @returns 与导出文件顺序一致的受限路径和来源引用。
 * @throws PatentToolError 模型数量不一致、无导出模型或路径不是 CAS 物化路径时。
 */
export function resolveCadSourceProjection(
  verified: VerifiedCadSource,
  figureInput: Readonly<Record<string, JsonValue>>,
  tool: string,
  explicitPaths?: readonly string[],
): ProjectionModelSources {
  const paths = modelPathsOfInput(figureInput)
  if (paths === undefined || paths === 'invalid') {
    throw new PatentToolError(
      'invalid_tool_input',
      '使用 cad_source_ref 的投影图必须给出合法且非空的 model_path 或 model_paths',
      { tool },
    )
  }
  if (verified.exportFiles.length === 0) {
    throw new PatentToolError('invalid_tool_input', 'CAD 来源清单没有可投影的导出模型', { tool })
  }
  if (paths.length !== verified.exportFiles.length) {
    throw new PatentToolError(
      'invalid_tool_input',
      `投影模型数量不一致：figure_input 给出 ${String(paths.length)} 个，来源清单导出 ${String(verified.exportFiles.length)} 个`,
      { tool },
    )
  }
  const resolvedPaths = verified.exportFiles.map((file, index) => {
    if (file.localPath === undefined) {
      throw new PatentToolError(
        'setup_required',
        `来源导出文件 ${file.source.ref} 尚未物化为当前案卷内的受限路径；受管构建需要独立投影物化端口`,
        { tool },
      )
    }
    const explicit = explicitPaths?.[index]
    if (explicit !== undefined && explicit !== file.localPath) {
      throw new PatentToolError(
        'invalid_tool_input',
        `投影模型路径 ${explicit} 与已验证 CAS 路径 ${file.localPath} 不一致`,
        { tool },
      )
    }
    return file.localPath
  })
  if (explicitPaths !== undefined && explicitPaths.length !== resolvedPaths.length) {
    throw new PatentToolError('invalid_tool_input', '显式投影路径数量与 CAD 来源导出文件数量不一致', { tool })
  }
  return { resolvedPaths, sources: verified.exportFiles.map(file => file.source) }
}
