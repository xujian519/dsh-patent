import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { isENOENT } from '@deepseek-ai/dsh-value'
import type { CaseAccessCapability } from './access.ts'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { authorizeWorkspace, normalizeWorkspacePath, type ResolvedConfig } from './config.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { WorkspaceModeWriteLock } from './case-lock.ts'

/** Storage mode selected for one authorized workspace on this device. */
export type CaseWorkspaceMode = 'legacy' | 'managed-local'

/** Device-local confirmation that one workspace uses a managed storage mode. */
export interface WorkspaceModeBinding {
  readonly workspaceRoot: string
  readonly mode: 'managed-local'
}

interface WorkspaceModeRecord {
  readonly schemaVersion: 1
  readonly workspaceRoot: string
  readonly mode: 'managed-local'
}

const modeRecordSchema: z.ZodType<WorkspaceModeRecord> = z.object({
  schemaVersion: z.literal(1),
  workspaceRoot: z.string().min(1),
  mode: z.literal('managed-local'),
}).strict()

function invalidModeState(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', message, { cause })
}

function parseModeRecord(text: string): WorkspaceModeRecord {
  let value: unknown
  try {
    value = parseCaseJson(text)
  } catch (error) {
    throw invalidModeState('案件工作目录模式记录不是有效 JSON', error)
  }
  const parsed = modeRecordSchema.safeParse(value)
  if (!parsed.success) throw invalidModeState('案件工作目录模式记录格式无效', parsed.error)
  return parsed.data
}

/** Device-local durable mode binding for each workspace shared by official hosts. */
export class LocalWorkspaceModeStore {
  private readonly deviceRoot: string
  private readonly modeDir: string
  private readonly stagingDir: string

  /** @param deviceRoot - Application-private device root shared by Desktop and controlled Web hosts. */
  constructor(deviceRoot: string) {
    this.deviceRoot = resolve(deviceRoot)
    this.modeDir = join(this.deviceRoot, 'bindings', 'workspace-modes')
    this.stagingDir = join(this.deviceRoot, 'staging', 'patent-case')
  }

  /**
   * Read the selected mode for one normalized workspace.
   * @param workspaceRoot - Normalized absolute workspace root.
   * @returns Stored managed mode, or `legacy` when no confirmation exists.
   */
  async read(workspaceRoot: string): Promise<CaseWorkspaceMode> {
    const path = this.modePath(workspaceRoot)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isENOENT(error)) return 'legacy'
      throw invalidModeState('无法读取本机案件工作目录模式', error)
    }
    const record = parseModeRecord(text)
    if (record.workspaceRoot !== workspaceRoot) {
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '案件工作目录模式记录与所选目录不一致')
    }
    return record.mode
  }

  /**
   * Record an explicit confirmation that one workspace uses managed-local storage.
   * The workspace mode write barrier excludes in-progress legacy writes while the record is published.
   * @param workspaceRoot - Normalized absolute workspace root.
   * @returns Existing or newly published device-local binding.
   */
  async activateManagedLocal(workspaceRoot: string): Promise<WorkspaceModeBinding> {
    const record: WorkspaceModeRecord = {
      schemaVersion: 1,
      workspaceRoot,
      mode: 'managed-local',
    }
    const path = this.modePath(workspaceRoot)
    const lock = await WorkspaceModeWriteLock.acquire(this.deviceRoot, workspaceRoot)
    try {
      const published = await publishImmutableFile(path, canonicalizeJson(record), this.stagingDir)
      if (published) return Object.freeze({ workspaceRoot, mode: 'managed-local' })
      let existingText: string
      try {
        existingText = await readFile(path, 'utf8')
      } catch (error) {
        throw invalidModeState('无法读取已发布的案件工作目录模式', error)
      }
      const existing = parseModeRecord(existingText)
      if (existing.workspaceRoot !== workspaceRoot) {
        throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '案件工作目录模式记录与所选目录不一致')
      }
      return Object.freeze({ workspaceRoot, mode: 'managed-local' })
    } finally {
      await lock.release()
    }
  }

  private modePath(workspaceRoot: string): string {
    const key = createHash('sha256').update(workspaceRoot).digest('hex')
    return join(this.modeDir, `${key}.json`)
  }
}

/** Authorized service-facing access to device-local workspace mode state. */
export class WorkspaceModeRuntime {
  private readonly modes: LocalWorkspaceModeStore

  /**
   * @param config - Resolved deployment configuration.
   * @param authorize - Access check bound to the mounted service instance and caller.
   */
  constructor(
    private readonly config: ResolvedConfig,
    private readonly authorize: (
      invocation: RemoteInvocation | undefined,
      capability: CaseAccessCapability,
      workspaceRoot: string,
    ) => Promise<void>,
  ) {
    this.modes = new LocalWorkspaceModeStore(config.deviceRoot)
  }

  /**
   * Read the durable case storage mode selected for one authorized workspace.
   * @param workspaceRoot - Configured local workspace root.
   * @param invocation - Trusted invocation of the access site.
   * @returns Stored mode after workspace and caller authorization.
   */
  async read(workspaceRoot: string, invocation: RemoteInvocation | undefined): Promise<CaseWorkspaceMode> {
    const authorized = authorizeWorkspace(this.config, normalizeWorkspacePath(workspaceRoot))
    await this.authorize(invocation, 'read', authorized)
    return this.modes.read(authorized)
  }

  /**
   * Record this device's explicit managed-local activation for one authorized workspace.
   * @param workspaceRoot - Configured local workspace root.
   * @param invocation - Trusted invocation of the access site.
   * @returns New or replayed managed-local confirmation.
   */
  async activateManagedLocal(
    workspaceRoot: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<WorkspaceModeBinding> {
    const authorized = authorizeWorkspace(this.config, normalizeWorkspacePath(workspaceRoot))
    await this.authorize(invocation, 'write', authorized)
    return this.modes.activateManagedLocal(authorized)
  }
}
