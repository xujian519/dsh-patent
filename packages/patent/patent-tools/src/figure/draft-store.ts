/**
 * 附图草稿的案卷存储：`<caseDir>/figure-drafts/fig-<N>.json`。
 *
 * 读取校验文件内容与请求图号一致；发布在跨进程文件锁内比较磁盘上的修订号基线
 * 再原子写入规范 JSON。草稿目录与 PDIR 文档、验收记录、receipt 分离。
 * @module @deepseek-ai/dsh-patent-tools/figure/draft-store
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileLockError, withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { FigureDraftError, readFigureDraft } from './draft.ts'
import type { FigureDraft } from './draft.ts'

/** 案卷内的草稿目录名。 */
export const FIGURE_DRAFTS_DIR = 'figure-drafts'

/**
 * 取得某图号草稿文件的路径。
 * @param caseDir - 案卷根目录。
 * @param figureNumber - 图号，从 1 起。
 * @returns 草稿文件绝对路径。
 * @throws FigureDraftError 图号不是大于 0 的整数（`shape-invalid`）。
 */
export function figureDraftPath(caseDir: string, figureNumber: number): string {
  if (!Number.isInteger(figureNumber) || figureNumber < 1) {
    throw new FigureDraftError('shape-invalid', `图号必须是大于 0 的整数：${String(figureNumber)}`)
  }
  return join(caseDir, FIGURE_DRAFTS_DIR, `fig-${figureNumber}.json`)
}

/**
 * 读取某图号的草稿；文件不存在时返回 undefined。
 * @param caseDir - 案卷根目录。
 * @param figureNumber - 图号，从 1 起。
 * @returns 已校验的草稿状态，或 undefined。
 * @throws FigureDraftError 文件不可读或内容不合法（`io-failed`、`shape-invalid`）。
 */
export async function readFigureDraftFile(caseDir: string, figureNumber: number): Promise<FigureDraft | undefined> {
  const path = figureDraftPath(caseDir, figureNumber)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (!isENOENT(error)) throw new FigureDraftError('io-failed', `附图草稿不可读：${path}`)
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureDraftError('shape-invalid', `附图草稿不是合法 JSON：${path}`)
  }
  const draft = readFigureDraft(parsed)
  if (draft.figureNumber !== figureNumber) {
    throw new FigureDraftError(
      'shape-invalid',
      `附图草稿文件图号 ${draft.figureNumber} 与请求图号 ${figureNumber} 不符：${path}`,
    )
  }
  return draft
}

/**
 * 发布一份草稿，在文件锁内核对磁盘上的修订号基线后原子写入。
 *
 * `expectedRevision` 为 `null` 表示新建：磁盘上不得已有草稿，且新草稿从修订号 1
 * 开始。给出基线修订号时，磁盘上的草稿修订号必须等于基线，新状态只允许是同一
 * 修订号（例如定稿）或下一个修订号。
 * @param caseDir - 案卷根目录。
 * @param next - 待发布的草稿状态。
 * @param expectedRevision - 调用方读到的磁盘修订号基线；新建为 `null`。
 * @returns 写入的草稿文件路径。
 * @throws FigureDraftError 基线不符（`stale-revision`）、修订号跳变（`invalid-transition`）、
 *   状态不合法（`shape-invalid`）、锁超时（`conflict`）或磁盘读写失败（`io-failed`）。
 */
export async function publishFigureDraft(
  caseDir: string,
  next: FigureDraft,
  expectedRevision: number | null,
): Promise<string> {
  const normalized = readFigureDraft(next)
  if (expectedRevision !== null && (!Number.isInteger(expectedRevision) || expectedRevision < 1)) {
    throw new FigureDraftError('shape-invalid', `基线修订号必须是大于 0 的整数或 null：${String(expectedRevision)}`)
  }
  const path = figureDraftPath(caseDir, normalized.figureNumber)
  try {
    await mkdir(dirname(path), { recursive: true })
    await withFileLock(path, async () => {
      const current = await readFigureDraftFile(caseDir, normalized.figureNumber)
      if (expectedRevision === null) {
        if (current !== undefined) {
          throw new FigureDraftError('stale-revision', `附图草稿已存在：${path}；新建草稿的基线必须为空`)
        }
        if (normalized.revision !== 1) {
          throw new FigureDraftError('shape-invalid', `新建草稿的修订号必须从 1 开始：${normalized.revision}`)
        }
      } else {
        if (current === undefined) {
          throw new FigureDraftError('stale-revision', `附图草稿不存在：${path}；基线修订号 ${expectedRevision} 无法匹配`)
        }
        if (current.caseId !== normalized.caseId) {
          throw new FigureDraftError(
            'shape-invalid',
            `附图草稿案卷 ${current.caseId} 与新状态案卷 ${normalized.caseId} 不符：${path}`,
          )
        }
        if (current.revision !== expectedRevision) {
          throw new FigureDraftError(
            'stale-revision',
            `附图草稿修订号已变化：基线 ${expectedRevision}，磁盘 ${current.revision}`,
          )
        }
        if (normalized.revision !== expectedRevision && normalized.revision !== expectedRevision + 1) {
          throw new FigureDraftError(
            'invalid-transition',
            `发布修订号 ${normalized.revision} 不能以基线 ${expectedRevision} 为起点；只允许同一修订号或下一个修订号`,
          )
        }
      }
      try {
        await writeFileAtomic(path, `${canonicalJson(normalized)}\n`, { mode: 0o644 })
      } catch {
        throw new FigureDraftError('io-failed', `附图草稿写入失败：${path}`)
      }
    })
  } catch (error) {
    if (error instanceof FileLockError) {
      throw new FigureDraftError('conflict', `附图草稿正在被其他操作写入：${path}`)
    }
    throw error
  }
  return path
}
