/**
 * 部件登记与映射表的独立当前指针。
 *
 * 指针按完整案件/项目作用域隔离；发布在文件锁内比较基线，同一基线只允许一次推进。
 * 正式附图引用不可变资源版本，不引用这些可移动指针。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-pointer-store
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileLockError, withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../../error.ts'

/** 支持独立当前指针的资源种类。 */
export type CadPointerResource = 'cad_component_registry' | 'cad_binding_table'

/** 一条可移动当前指针。 */
export type CadResourcePointer = {
  readonly version: 1
  readonly resource: CadPointerResource
  readonly scope: CadSourceScope
  readonly ref: string
  readonly sha256: string
  readonly updatedAt: string
}

const POINTER_TOOL = 'cad_pointer_store'
const SHA256 = /^[0-9a-f]{64}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scopeKey(scope: CadSourceScope): string {
  return sha256Hex(canonicalJson(scope))
}

/**
 * 取得某作用域独立当前指针的文件路径。
 * @param caseDir - 案卷根目录。
 * @param scope - 完整案件或项目作用域。
 * @param resource - 登记或映射表。
 * @returns 该作用域独占的当前指针路径。
 */
export function cadPointerPath(caseDir: string, scope: CadSourceScope, resource: CadPointerResource): string {
  const directory = resource === 'cad_component_registry' ? 'cad-components' : 'cad-bindings'
  return join(caseDir, directory, 'current', `${scopeKey(scope)}.json`)
}

function parsePointer(value: unknown, path: string): CadResourcePointer {
  if (!isRecord(value)) throw new PatentToolError('tool_execution_failed', `CAD 当前指针必须是对象：${path}`, { tool: POINTER_TOOL })
  const resource = value['resource']
  const scope = value['scope']
  const ref = value['ref']
  const sha256 = value['sha256']
  if (
    value['version'] !== 1
    || (resource !== 'cad_component_registry' && resource !== 'cad_binding_table')
    || !isRecord(scope)
    || typeof ref !== 'string'
    || typeof sha256 !== 'string'
    || !SHA256.test(sha256)
    || ref !== `${resource}@${sha256}`
    || typeof value['updatedAt'] !== 'string'
    || value['updatedAt'].trim() === ''
  ) throw new PatentToolError('tool_execution_failed', `CAD 当前指针字段不合法：${path}`, { tool: POINTER_TOOL })
  return value as CadResourcePointer
}

/**
 * 读取并校验独立当前指针；文件不存在时返回 undefined。
 * @param path - 指针路径。
 * @param resource - 期望资源种类。
 * @param scope - 期望的完整作用域。
 * @returns 当前指针或 undefined。
 * @throws PatentToolError 指针损坏或作用域/资源不匹配时。
 */
export async function readCadResourcePointer(
  path: string,
  resource: CadPointerResource,
  scope: CadSourceScope,
): Promise<CadResourcePointer | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw new PatentToolError('tool_execution_failed', `CAD 当前指针不可读：${path}`, { tool: POINTER_TOOL })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PatentToolError('tool_execution_failed', `CAD 当前指针不是合法 JSON：${path}`, { tool: POINTER_TOOL })
  }
  const pointer = parsePointer(parsed, path)
  if (pointer.resource !== resource || canonicalJson(pointer.scope) !== canonicalJson(scope)) {
    throw new PatentToolError('path_not_allowed', `CAD 当前指针的作用域或资源不匹配：${path}`, { tool: POINTER_TOOL })
  }
  return pointer
}

/**
 * 在文件锁内按基线推进当前指针；同一基线被并发推进时第二次报 `file_conflict`。
 * @param path - 指针路径。
 * @param pointer - 待发布指针。
 * @param expectedBaseRef - 调用方读取到的旧基线引用；首次发布为 undefined。
 * @throws PatentToolError 基线已变化或锁不可得时。
 */
export async function publishCadResourcePointer(
  path: string,
  pointer: CadResourcePointer,
  expectedBaseRef: string | undefined,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  try {
    await withFileLock(path, async () => {
      const current = await readCadResourcePointer(path, pointer.resource, pointer.scope)
      if (current?.ref === pointer.ref) return
      if (current?.ref !== expectedBaseRef) {
        throw new PatentToolError(
          'file_conflict',
          `CAD 当前指针已被推进：基线 ${expectedBaseRef ?? '无'}，当前 ${current?.ref ?? '无'}`,
          { tool: POINTER_TOOL, expectedBaseRef: expectedBaseRef ?? null, actualRef: current?.ref ?? null },
        )
      }
      await writeFileAtomic(path, `${canonicalJson(pointer)}\n`, { mode: 0o644 })
    })
  } catch (error) {
    if (error instanceof FileLockError) {
      throw new PatentToolError('file_conflict', 'CAD 当前指针正在被其他操作写入', { tool: POINTER_TOOL })
    }
    throw error
  }
}
