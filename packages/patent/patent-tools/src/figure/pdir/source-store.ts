/**
 * 附图正式制品的不可变来源存储与当前版本指针。
 *
 * 来源按内容寻址写入 `figure-sources/<sha256>.<role>.{json,svg}`，同摘要同内容
 * 幂等、旧内容只读；当前版本指针只在 artifact 写入内容寻址存储成功后原子发布，
 * 基于旧指针的并发构建以 `file_conflict` 拒绝。指针与来源都不保存密钥或案卷外路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/source-store
 */

import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileLockError, withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../../error.ts'

/** 来源写入与指针发布的工具标识。 */
const SOURCE_TOOL = 'build_pdir_figure_artifact'

/** 当前版本指针中的一条来源引用；摘要是完整 64 位十六进制。 */
export type FigureSourcePointerRef = {
  readonly ref: string
  readonly sha256: string
}

/** 图当前版本指针；只在 artifact 已写入后发布，指向内容寻址的不可变来源。 */
export type FigureSourceCurrentPointer = {
  readonly version: 1
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifactRef: string
  readonly artifactDigest: string
  /** Whether this revision may later receive a delivery receipt; narrow-mode edits set false. */
  readonly deliveryEligible?: boolean
  readonly sources: {
    readonly input: FigureSourcePointerRef
    readonly geometry: FigureSourcePointerRef
    readonly svg: FigureSourcePointerRef
    readonly specification?: FigureSourcePointerRef
  }
}

/** 指针文件名主干；与交付文件主干一致。 */
function pointerStem(figureNumber: number, panelSuffix?: string): string {
  return `fig${String(figureNumber)}${panelSuffix ?? ''}`
}

/**
 * 当前版本指针路径：`figure-sources/current/<stem>.json`。
 * @param caseDir - 案卷目录。
 * @param figureNumber - 图号。
 * @param panelSuffix - 已校验的面板后缀。
 * @returns 指针文件绝对路径。
 */
export function currentPointerPath(caseDir: string, figureNumber: number, panelSuffix?: string): string {
  return join(caseDir, 'figure-sources', 'current', `${pointerStem(figureNumber, panelSuffix)}.json`)
}

/**
 * 读取图当前版本指针；文件不存在时返回 undefined。
 * @param caseDir - 案卷目录。
 * @param figureNumber - 图号。
 * @param panelSuffix - 面板后缀。
 * @returns 已校验的当前版本指针或 undefined。
 * @throws PatentToolError 指针损坏或图身份不符时。
 */
export async function readCurrentFigurePointer(
  caseDir: string,
  figureNumber: number,
  panelSuffix?: string,
): Promise<FigureSourceCurrentPointer | undefined> {
  const path = currentPointerPath(caseDir, figureNumber, panelSuffix)
  const pointer = await readPointerFile(path)
  if (pointer === undefined) return undefined
  if (pointer.figureNumber !== figureNumber || pointer.panelSuffix !== panelSuffix) {
    throw new PatentToolError(
      'file_conflict',
      `当前版本指针 ${path} 属于图 ${String(pointer.figureNumber)}（${pointer.panelSuffix ?? ''}），与请求图 ${String(figureNumber)}（${panelSuffix ?? ''}）不符`,
      { tool: SOURCE_TOOL },
    )
  }
  return pointer
}

/**
 * 写入一份内容寻址来源并读回校验；同摘要同内容幂等，旧内容不可覆盖。
 * @param path - 内容寻址路径。
 * @param text - 期望正文。
 * @param expectedSha256 - 期望摘要。
 * @param label - 面向诊断的来源名称。
 * @throws PatentToolError 同路径已有不同内容，或写入后摘要不符时。
 */
export async function writeImmutableSource(
  path: string,
  text: string,
  expectedSha256: string,
  label: string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  let existing: string | undefined
  try {
    existing = await readFile(path, 'utf8')
  } catch (error) {
    if (!isMissingFile(error)) throw error
  }
  if (existing !== undefined) {
    if (sha256Hex(existing) !== expectedSha256) {
      throw new PatentToolError(
        'file_conflict',
        `${label} ${path} 已存在且摘要不符；源文件保持只读，拒绝覆盖旧版本`,
        { tool: SOURCE_TOOL },
      )
    }
    return
  }
  await writeFileAtomic(path, text, { mode: 0o644 })
  await chmod(path, 0o444)
  const written = await readFile(path, 'utf8')
  if (sha256Hex(written) !== expectedSha256) {
    throw new PatentToolError(
      'tool_execution_failed',
      `${label} 写入后摘要校验失败：期望 ${expectedSha256}`,
      { tool: SOURCE_TOOL },
    )
  }
}

/**
 * 读取当前版本指针用于构建基线校验；文件不存在时返回 undefined。
 * @param path - 指针路径。
 * @param caseId - 调用方案件。
 * @param figureId - 调用方图 id。
 * @returns 已校验指针或 undefined。
 * @throws PatentToolError 指针损坏或属于另一案件/图时。
 */
export async function readCurrentPointer(
  path: string,
  caseId: CaseId,
  figureId: FigureId,
): Promise<FigureSourceCurrentPointer | undefined> {
  const pointer = await readPointerFile(path)
  if (pointer === undefined) return undefined
  if (pointer.caseId !== caseId || pointer.figureId !== figureId) {
    throw new PatentToolError(
      'file_conflict',
      `当前版本指针 ${path} 属于 ${pointer.caseId}/${pointer.figureId}，与本次 ${caseId}/${figureId} 不符`,
      { tool: SOURCE_TOOL },
    )
  }
  return pointer
}

/**
 * 读取并校验任意当前版本指针文件；文件不存在时返回 undefined。
 * @param path - 指针文件路径；调用方负责把路径限制在案卷内。
 * @returns 已校验的当前版本指针或 undefined。
 * @throws PatentToolError 指针损坏或形状不合法时。
 */
export async function readCurrentFigurePointerFile(path: string): Promise<FigureSourceCurrentPointer | undefined> {
  return readPointerFile(path)
}

/** 读取并解析指针文件；文件不存在时返回 undefined。 */
async function readPointerFile(path: string): Promise<FigureSourceCurrentPointer | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return undefined
    throw new PatentToolError(
      'tool_execution_failed',
      `当前版本指针不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFile 只以 Error 拒绝 */ String(error)}`,
      { tool: SOURCE_TOOL },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PatentToolError('tool_execution_failed', `当前版本指针不是合法 JSON：${path}`, { tool: SOURCE_TOOL })
  }
  return parseCurrentPointer(parsed, path)
}

/** 校验未知 JSON 是否为当前版本指针。 */
function parseCurrentPointer(value: unknown, path: string): FigureSourceCurrentPointer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PatentToolError('tool_execution_failed', `当前版本指针形状不合法：${path}`, { tool: SOURCE_TOOL })
  }
  const record = value as Record<string, unknown>
  const sources = record['sources']
  if (
    record['version'] !== 1
    || typeof record['caseId'] !== 'string'
    || typeof record['figureId'] !== 'string'
    || typeof record['figureNumber'] !== 'number'
    || typeof record['artifactRef'] !== 'string'
    || typeof record['artifactDigest'] !== 'string'
    || typeof sources !== 'object'
    || sources === null
    || Array.isArray(sources)
  ) {
    throw new PatentToolError('tool_execution_failed', `当前版本指针形状不合法：${path}`, { tool: SOURCE_TOOL })
  }
  if (record['deliveryEligible'] !== undefined && typeof record['deliveryEligible'] !== 'boolean') {
    throw new PatentToolError('tool_execution_failed', `当前版本指针 deliveryEligible 必须是布尔值：${path}`, { tool: SOURCE_TOOL })
  }
  const sourceRecord = sources as Record<string, unknown>
  for (const key of ['input', 'geometry', 'svg'] as const) {
    const entry = sourceRecord[key]
    if (
      typeof entry !== 'object'
      || entry === null
      || Array.isArray(entry)
      || typeof (entry as Record<string, unknown>)['ref'] !== 'string'
      || typeof (entry as Record<string, unknown>)['sha256'] !== 'string'
    ) {
      throw new PatentToolError('tool_execution_failed', `当前版本指针缺少 ${key} 来源：${path}`, { tool: SOURCE_TOOL })
    }
  }
  return value as FigureSourceCurrentPointer
}

/**
 * 原子发布当前版本指针；同一基线的并发构建只有一个能推进指针。
 *
 * 读-比较-写入在跨进程文件锁内完成；发布成功或内容已同引用时，在同一把锁内
 * 执行调用方的提交动作（例如替换配套交付 SVG），避免其它构建插入覆盖。
 * @param path - 指针路径。
 * @param pointer - 待发布指针。
 * @param expectedBaseRef - 本次构建开始时读取到的当前 artifact 引用。
 * @param commit - 指针确认后、锁释放前执行的提交动作。
 * @throws PatentToolError 当前指针已被其他构建推进到不同内容，或无法取得写入锁时。
 */
export async function publishCurrentPointer(
  path: string,
  pointer: FigureSourceCurrentPointer,
  expectedBaseRef: string | undefined,
  commit?: () => Promise<void>,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  try {
    await withFileLock(path, async () => {
      const current = await readCurrentPointer(path, pointer.caseId, pointer.figureId)
      if (current?.artifactRef !== pointer.artifactRef) {
        if (current?.artifactRef !== expectedBaseRef) {
          throw new PatentToolError(
            'file_conflict',
            `图 ${pointer.figureId} 的当前版本已变化：基线 ${expectedBaseRef ?? '无'}，当前 ${current?.artifactRef ?? '无'}；请基于最新版本重新构建`,
            {
              tool: SOURCE_TOOL,
              figureId: pointer.figureId,
              expectedArtifactRef: expectedBaseRef ?? null,
              actualArtifactRef: current?.artifactRef ?? null,
            },
          )
        }
        await writeFileAtomic(path, `${canonicalJson(pointer)}\n`, { mode: 0o644 })
      }
      await commit?.()
    })
  } catch (error) {
    if (error instanceof FileLockError) {
      throw new PatentToolError(
        'file_conflict',
        `图 ${pointer.figureId} 的当前版本正在被其他构建写入`,
        { tool: SOURCE_TOOL, figureId: pointer.figureId },
      )
    }
    throw error
  }
}

/** 判断文件系统错误是否为不存在。 */
function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}
