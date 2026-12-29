import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'
import { isENOENT } from '@deepseek-ai/dsh-value'
import type { CaseAccessCapability } from './access.ts'
import { canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import { authorizeWorkspace, normalizeWorkspacePath, type ResolvedConfig } from './config.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { WorkspaceModeWriteLock } from './case-lock.ts'
import { resolveWorkspaceRoot, workspaceIdentityKey } from './workspace-identity.ts'

import {
  LEGACY_WORKSPACE_MODE,
  MANAGED_LOCAL_WORKSPACE_MODE,
  type CaseWorkspaceMode,
} from './workspace-mode-vocabulary.ts'

export {
  isLegacyWorkspaceMode,
  isManagedLocalWorkspaceMode,
  LEGACY_WORKSPACE_MODE,
  MANAGED_LOCAL_WORKSPACE_MODE,
} from './workspace-mode-vocabulary.ts'
export type { CaseWorkspaceMode } from './workspace-mode-vocabulary.ts'

/** Device-local confirmation that one workspace uses a managed storage mode. */
export interface WorkspaceModeBinding {
  readonly workspaceRoot: string
  readonly mode: typeof MANAGED_LOCAL_WORKSPACE_MODE
}

interface WorkspaceModeRecord {
  readonly schemaVersion: 1
  readonly workspaceRoot: string
  readonly mode: typeof MANAGED_LOCAL_WORKSPACE_MODE
}

const modeRecordSchema: z.ZodType<WorkspaceModeRecord> = z.object({
  schemaVersion: z.literal(1),
  workspaceRoot: z.string().min(1),
  mode: z.literal(MANAGED_LOCAL_WORKSPACE_MODE),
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
   * Read the selected mode for one workspace, keyed by its physical identity.
   * @param workspaceRoot - Absolute workspace root.
   * @param legacyWorkspaceRoot - Original caller spelling, used only to find a pre-identity record.
   * @returns Stored managed mode, or `legacy` when no confirmation exists.
   */
  async read(workspaceRoot: string, legacyWorkspaceRoot: string = workspaceRoot): Promise<CaseWorkspaceMode> {
    const canonical = resolveWorkspaceRoot(workspaceRoot)
    const identity = workspaceIdentityKey(canonical)
    const record = await this.readRecord(this.modePathForIdentity(identity), identity)
      ?? await this.readLegacyRecord([legacyWorkspaceRoot, workspaceRoot, canonical], identity)
    return record?.mode ?? LEGACY_WORKSPACE_MODE
  }

  /**
   * Record an explicit confirmation that one workspace uses managed-local storage.
   * The workspace mode write barrier excludes in-progress legacy writes while the record is published.
   * @param workspaceRoot - Absolute workspace root.
   * @param legacyWorkspaceRoot - Original caller spelling, used only to find a pre-identity record.
   * @returns Existing or newly published device-local binding.
   */
  async activateManagedLocal(
    workspaceRoot: string,
    legacyWorkspaceRoot: string = workspaceRoot,
  ): Promise<WorkspaceModeBinding> {
    const canonical = resolveWorkspaceRoot(workspaceRoot)
    const identity = workspaceIdentityKey(canonical)
    const record: WorkspaceModeRecord = {
      schemaVersion: 1,
      workspaceRoot: canonical,
      mode: MANAGED_LOCAL_WORKSPACE_MODE,
    }
    const path = this.modePathForIdentity(identity)
    const lock = await WorkspaceModeWriteLock.acquire(this.deviceRoot, canonical)
    try {
      if (await this.readRecord(path, identity) === undefined) {
        await this.readLegacyRecord([legacyWorkspaceRoot, workspaceRoot, canonical], identity)
      }
      const published = await publishImmutableFile(path, canonicalizeJson(record), this.stagingDir)
      if (published) return Object.freeze({ workspaceRoot: canonical, mode: MANAGED_LOCAL_WORKSPACE_MODE })
      let existingText: string
      try {
        existingText = await readFile(path, 'utf8')
      } catch (error) {
        throw invalidModeState('无法读取已发布的案件工作目录模式', error)
      }
      const existing = parseModeRecord(existingText)
      if (workspaceIdentityKey(existing.workspaceRoot) !== identity) {
        throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '案件工作目录模式记录与所选目录不一致')
      }
      return Object.freeze({ workspaceRoot: canonical, mode: MANAGED_LOCAL_WORKSPACE_MODE })
    } finally {
      await lock.release()
    }
  }

  private async readRecord(path: string, identity: string): Promise<WorkspaceModeRecord | undefined> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isENOENT(error)) return undefined
      throw invalidModeState('无法读取本机案件工作目录模式', error)
    }
    const record = parseModeRecord(text)
    if (workspaceIdentityKey(record.workspaceRoot) !== identity) {
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '案件工作目录模式记录与所选目录不一致')
    }
    return record
  }

  /**
   * Read a mode record written with the pre-identity lexical path key, so a
   * device upgrading from the earlier key derivation keeps its managed mode.
   */
  private async readLegacyRecord(
    workspaceRoots: readonly string[],
    identity: string,
  ): Promise<WorkspaceModeRecord | undefined> {
    const seen = new Set<string>()
    for (const workspaceRoot of workspaceRoots) {
      const legacyKey = createHash('sha256').update(resolve(expandHomePath(workspaceRoot))).digest('hex')
      if (seen.has(legacyKey)) continue
      seen.add(legacyKey)
      const record = await this.readRecord(join(this.modeDir, `${legacyKey}.json`), identity)
      if (record === undefined) continue
      const canonical = resolveWorkspaceRoot(record.workspaceRoot)
      const migrated: WorkspaceModeRecord = { schemaVersion: 1, workspaceRoot: canonical, mode: MANAGED_LOCAL_WORKSPACE_MODE }
      const published = await publishImmutableFile(
        this.modePathForIdentity(identity),
        canonicalizeJson(migrated),
        this.stagingDir,
      )
      return published ? migrated : record
    }
    return undefined
  }

  private modePathForIdentity(identity: string): string {
    const key = createHash('sha256').update(identity).digest('hex')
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
    return this.modes.read(authorized, workspaceRoot)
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
    return this.modes.activateManagedLocal(authorized, workspaceRoot)
  }
}
