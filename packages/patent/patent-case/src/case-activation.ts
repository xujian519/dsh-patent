import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { CaseInitializationLock } from './case-lock.ts'
import {
  stageVerifiedCaseBackupActivation,
  verifyCaseBackup,
  type CaseBackupActivationResult,
} from './case-backup.ts'
import { PatentCaseProtocolError } from './error.ts'
import { casePackageSourceDigest } from './local-case-catalog.ts'
import { LocalCasePackageStore } from './local-case-store.ts'
import type { MatterId } from './types.ts'
import type { LocalWorkspaceAnchorStore } from './workspace-anchor.ts'

/** Host-owned device state required to activate a verified case backup. */
export interface CaseActivationDependencies {
  readonly deviceRoot: string
  readonly anchors: LocalWorkspaceAnchorStore
}

type AnchorState = 'none' | 'current' | 'other-workspace'

function unavailable(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

function conflict(message: string, cause?: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError(
    'WORKSPACE_CONFLICT',
    message,
    cause === undefined ? undefined : { cause },
  )
}

async function inspectAnchor(
  anchors: LocalWorkspaceAnchorStore,
  matterId: MatterId,
  workspaceRoot: string,
): Promise<AnchorState> {
  try {
    await anchors.bind(matterId, workspaceRoot, 'require')
    return 'current'
  } catch (error) {
    if (!(error instanceof PatentCaseProtocolError)) throw error
    if (error.code === 'CASE_NOT_ADOPTED') return 'none'
    if (error.code === 'WORKSPACE_CONFLICT') return 'other-workspace'
    throw error
  }
}

async function inspectDestination(path: string): Promise<'missing' | 'present' | 'invalid'> {
  try {
    const stat = await lstat(path)
    return stat.isDirectory() && !stat.isSymbolicLink() ? 'present' : 'invalid'
  } catch (error) {
    if (isENOENT(error)) return 'missing'
    throw unavailable('无法检查活动案件包目标位置', error)
  }
}

async function ensurePackagesDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true, mode: 0o700 })
  } catch (error) {
    throw unavailable('无法准备活动案件包目录', error)
  }
}

async function cleanupActivationContainer(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    // The active package and anchor are complete; only an isolated manifest container remains.
    /* v8 ignore next -- Activation is durable; cleanup failure needs no failure outcome. */
    void error
  }
}

/**
 * Activate one verified backup as the local immutable package and workspace anchor.
 * @param backupRoot - Complete backup or isolated restore directory to verify again under lock.
 * @param workspaceRoot - Authorized workspace that will receive the active package and anchor.
 * @param dependencies - Device-local root and workspace anchor store owned by the host runtime.
 * @returns Activated or already-active matter identity, workspace, and verified source digest.
 * @remarks Activation never overwrites an existing active case. A fresh copy is staged, verified,
 *   moved into `_patent-case/packages/<matterId>`, and anchored last.
 */
export async function activateCasePackageBackup(
  backupRoot: string,
  workspaceRoot: string,
  dependencies: CaseActivationDependencies,
): Promise<CaseBackupActivationResult> {
  const authorized = resolve(workspaceRoot)
  const initial = await verifyCaseBackup(backupRoot)
  const matterId = initial.manifest.matterId
  const lock = await CaseInitializationLock.acquire(dependencies.deviceRoot, matterId)
  try {
    const verified = await verifyCaseBackup(backupRoot)
    /* v8 ignore next 3 -- The same backup path is verified twice under the matter lock; only external replacement can switch its matter. */
    if (verified.manifest.matterId !== matterId) {
      throw new PatentCaseProtocolError('BACKUP_INCOMPLETE', '备份在核对期间更换了 Matter，拒绝接管')
    }
    const anchor = await inspectAnchor(dependencies.anchors, matterId, authorized)
    if (anchor === 'other-workspace') {
      throw conflict(`案件 ${matterId} 已锚定到另一工作目录，不能同时激活第二个本机位置`)
    }
    const store = new LocalCasePackageStore(authorized, dependencies.deviceRoot)
    const pkg = store.open(matterId)
    const destination = await inspectDestination(pkg.root)
    if (destination === 'invalid') {
      throw conflict(`目标位置不是真实案件包目录，拒绝覆盖：${pkg.root}`)
    }
    if (destination === 'present') {
      let snapshot: Awaited<ReturnType<typeof pkg.read>>
      try {
        snapshot = await pkg.read()
      } catch (error) {
        throw conflict(`目标位置已有无法核验的案件包：${pkg.root}`, error)
      }
      if (casePackageSourceDigest(snapshot) !== verified.sourceDigest) {
        throw conflict(`目标位置已有另一案件包，拒绝覆盖或自动套用备份：${pkg.root}`)
      }
      if (anchor === 'none') await dependencies.anchors.bind(matterId, authorized, 'write')
      return {
        matterId,
        workspaceRoot: authorized,
        sourceDigest: verified.sourceDigest,
        status: anchor === 'current' ? 'existing' : 'activated',
      }
    }
    if (anchor === 'current') {
      throw conflict(`案件 ${matterId} 已锚定到本机工作目录，但活动案件包不存在`)
    }
    const staged = await stageVerifiedCaseBackupActivation(verified, authorized)
    await ensurePackagesDirectory(join(authorized, '_patent-case', 'packages'))
    try {
      await rename(staged.packageRoot, pkg.root)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      /* v8 ignore next 3 -- Destination is absent under the initialization lock; only an external creation before rename conflicts. */
      if (code === 'EEXIST' || code === 'ENOTEMPTY') {
        throw conflict(`目标位置在接管期间出现另一案件包：${pkg.root}`, error)
      }
      throw unavailable('无法发布活动案件包', error)
    }
    try {
      await dependencies.anchors.bind(matterId, authorized, 'write')
    } catch (error) {
      /* v8 ignore start -- Anchor state was checked under the initialization lock; only a concurrent non-locking host can fail here. */
      await rm(pkg.root, { recursive: true, force: true })
      throw error
      /* v8 ignore stop */
    }
    await cleanupActivationContainer(staged.activationRoot)
    return {
      matterId,
      workspaceRoot: authorized,
      sourceDigest: staged.sourceDigest,
      status: 'activated',
    }
  } finally {
    await lock.release()
  }
}
