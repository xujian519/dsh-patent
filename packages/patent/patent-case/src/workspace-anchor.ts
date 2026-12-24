import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import type { MatterId } from './types.ts'
import { resolveWorkspaceRoot, workspaceIdentityKey } from './workspace-identity.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/

interface WorkspaceAnchorRecord {
  readonly schemaVersion: 1
  readonly matterId: MatterId
  readonly workspaceRoot: string
}

const anchorSchema: z.ZodType<WorkspaceAnchorRecord> = z.object({
  schemaVersion: z.literal(1),
  matterId: z.string().regex(MATTER_ID).transform(value => value as Branded<'PatentCaseMatterId'>),
  workspaceRoot: z.string().refine(isAbsolute, 'workspaceRoot 必须为绝对路径'),
}).strict()

function unknownState(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', message, { cause })
}

function parseAnchor(text: string): WorkspaceAnchorRecord {
  let value: unknown
  try {
    value = parseCaseJson(text)
  } catch (error) {
    throw unknownState('案件工作目录锚点不是有效 JSON', error)
  }
  const parsed = anchorSchema.safeParse(value)
  if (!parsed.success) throw unknownState('案件工作目录锚点格式无效', parsed.error)
  return parsed.data
}

/**
 * Device-local immutable binding from one matter to its single package workspace.
 */
export class LocalWorkspaceAnchorStore {
  private readonly anchorDir: string
  private readonly stagingDir: string

  /**
   * @param deviceRoot - Shared application-private device root.
   */
  constructor(deviceRoot: string) {
    this.anchorDir = join(resolve(deviceRoot), 'bindings', 'workspaces')
    this.stagingDir = join(resolve(deviceRoot), 'staging', 'patent-case')
  }

  /**
   * Verify or establish the one package workspace anchored for a matter.
   * @param matterId - Validated matter identity.
   * @param workspaceRoot - Authorized workspace requested by the caller.
   * @param mode - `read` verifies an existing anchor without creating one, `require` refuses an
   *   unanchored matter, and `write` claims an unanchored matter.
   * @returns The anchored absolute workspace root.
   */
  async bind(matterId: MatterId, workspaceRoot: string, mode: 'read' | 'require' | 'write'): Promise<string> {
    if (!MATTER_ID.test(matterId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '案件目录名不是有效的 MatterId')
    }
    const normalized = resolveWorkspaceRoot(workspaceRoot)
    if (mode === 'require') {
      const existing = await this.readOptionalAnchor(matterId)
      if (existing === undefined) {
        throw new PatentCaseProtocolError('CASE_NOT_ADOPTED', `案件 ${matterId} 尚未在本机接管`)
      }
      return this.claim(existing, normalized)
    }
    if (mode === 'read') {
      const existing = await this.readOptionalAnchor(matterId)
      if (existing === undefined) return normalized
      return this.claim(existing, normalized)
    }
    const candidate: WorkspaceAnchorRecord = { schemaVersion: 1, matterId, workspaceRoot: normalized }
    if (await publishImmutableFile(this.anchorPath(matterId), canonicalizeJson(candidate), this.stagingDir)) {
      return normalized
    }
    return this.claim(await this.readRequiredAnchor(matterId), normalized)
  }

  private claim(anchor: WorkspaceAnchorRecord, workspaceRoot: string): string {
    if (workspaceIdentityKey(anchor.workspaceRoot) !== workspaceIdentityKey(workspaceRoot)) {
      throw new PatentCaseProtocolError(
        'WORKSPACE_CONFLICT',
        `案件 ${anchor.matterId} 已锚定在工作目录 ${anchor.workspaceRoot}，拒绝写入 ${workspaceRoot}`,
      )
    }
    return resolveWorkspaceRoot(anchor.workspaceRoot)
  }

  private anchorPath(matterId: MatterId): string {
    return join(this.anchorDir, `${matterId}.json`)
  }

  private async readOptionalAnchor(matterId: MatterId): Promise<WorkspaceAnchorRecord | undefined> {
    let text: string
    try {
      text = await readFile(this.anchorPath(matterId), 'utf8')
    } catch (error) {
      if (isENOENT(error)) return undefined
      throw unknownState(`案件 ${matterId} 的工作目录锚点无法读取`, error)
    }
    return parseAnchor(text)
  }

  private async readRequiredAnchor(matterId: MatterId): Promise<WorkspaceAnchorRecord> {
    try {
      return parseAnchor(await readFile(this.anchorPath(matterId), 'utf8'))
    } catch (error) {
      throw unknownState(`案件 ${matterId} 的工作目录锚点发布后无法回读`, error)
    }
  }
}
