import { afterEach, describe, expect, it } from 'vitest'
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest, canonicalizeJson, contentDigest, type CandidateId, type DecisionId, type Digest, type MatterId, type OperationId, type RequirementId, type ResourceId, type RevisionId } from '../src/protocol.ts'
import {
  exportCaseBackup,
  restoreCaseBackup,
  verifyCaseBackup as verifyBackupDirectory,
  writeCaseBackupTree,
  type CaseBackupManifest,
} from '../src/case-backup.ts'
import { activateCasePackageBackup } from '../src/case-activation.ts'
import { LocalWorkspaceAnchorStore } from '../src/workspace-anchor.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-backup-workspace-'))
  const restoreWorkspace = await mkdtemp(join(tmpdir(), 'dsh-case-backup-restore-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-backup-device-'))
  const support = await mkdtemp(join(workspace, 'support-'))
  roots.push(workspace, restoreWorkspace, deviceRoot)
  return { workspace, restoreWorkspace, deviceRoot, support }
}

async function service(deviceRoot: string, workspaces: string[], exportRoots?: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces,
    ...(exportRoots === undefined ? {} : { exportRoots }),
  })
  return context.patentCase
}

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const otherMatterId = brandString<MatterId>('matter_22222222222222222222222222222222')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const secondResourceId = brandString<ResourceId>('resource_22222222222222222222222222222222')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')
const decisionId = brandString<DecisionId>('decision_11111111111111111111111111111111')
const childDecisionId = brandString<DecisionId>('decision_22222222222222222222222222222222')
const requirementId = brandString<RequirementId>('requirement_11111111111111111111111111111111')

let operationSequence = 0
function operation(action: string, baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = []) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}`,
    matterId,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

function objectPath(workspace: string, digest: Digest): string {
  const hex = digest.slice('sha256:'.length)
  return join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
}

async function buildCase(
  patentCase: Context['patentCase'],
  workspace: string,
  options: { object?: boolean; commit?: boolean; requires?: readonly string[]; content?: string } = {},
) {
  const create = await patentCase.beginOperation(operation('case.create'))
  await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId, source: { kind: 'new' }, operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId, scope: 'shared', domainType: 'patent-writing', operationId: write.context.operationId,
  }))
  const bytes = encoder.encode(options.content ?? 'complete case bytes')
  const digest = contentDigest(bytes)
  const requires = options.requires
  const revision = record('case.revision', {
    revisionId, resourceId, parentRevisionIds: [], snapshotDigest: digest,
    mediaType: 'text/plain', byteLength: bytes.byteLength, domainRecordIds: [],
  }, requires === undefined ? {} : { requires })
  await createCaseHostWriter(patentCase).putCaseRecord(
    write.context,
    workspace,
    revision,
    requires === undefined ? {} : { capabilities: requires },
  )
  if (options.object !== false) await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes)
  if (options.commit !== false) {
    await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId, revisionId }],
      recordRefs: [canonicalDigest(revision)],
      restrictionGeneration: 0,
    }), requires === undefined ? {} : { capabilities: requires })
  }
  const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
  return { bytes, digest, revision, packageRoot, objectPath: objectPath(workspace, digest), writeContext: write.context }
}

async function buildReferencedCase(patentCase: Context['patentCase'], workspace: string) {
  const built = await buildCase(patentCase, workspace)
  const writer = built.writeContext
  await createCaseHostWriter(patentCase).putCaseRecord(writer, workspace, record('case.resource', {
    resourceId: secondResourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: writer.operationId,
  }))
  const domain = record('patent.writing.analysis', { ok: true })
  await createCaseHostWriter(patentCase).putCaseRecord(writer, workspace, domain)
  const plainValidation = record('case.validation', {
    validationId: 'validation_11111111111111111111111111111111',
    capability: 'patent-writing-check',
    implementationVersion: '1',
    ruleVersion: '1',
    inputRefs: [],
    outputDigests: [built.digest],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
  })
  const integratedValidation = record('case.validation', {
    validationId: 'validation_22222222222222222222222222222222',
    capability: 'patent-writing-check',
    implementationVersion: '1',
    ruleVersion: '1',
    inputRefs: [],
    outputDigests: [built.digest],
    outcome: 'passed',
    conditions: [],
    restrictionGeneration: 0,
    integration: {
      mode: 'independent',
      revisionRefs: [{ resourceId, revisionId, snapshotDigest: built.digest }],
    },
  })
  await createCaseHostWriter(patentCase).putCaseRecord(writer, workspace, plainValidation)
  await createCaseHostWriter(patentCase).putCaseRecord(writer, workspace, integratedValidation)

  const candidateOperation = await patentCase.beginOperation(operation('case.candidate', [
    { resourceId, revisionId },
    { resourceId: secondResourceId, revisionId: null },
  ]))
  await createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', {
    candidateId,
    operationId: candidateOperation.context.operationId,
    targets: [
      { resourceId, baseRevisionId: revisionId },
      { resourceId: secondResourceId, baseRevisionId: null },
    ],
    artifactDigests: [built.digest],
    domainRecordIds: [canonicalDigest(domain), canonicalDigest(plainValidation), canonicalDigest(integratedValidation)],
    inputRefs: [],
    restrictionGeneration: 0,
    requestDigest: candidateOperation.context.requestDigest,
  }))

  const rootDecisionOperation = await patentCase.beginOperation(operation('case.decision'))
  await createCaseHostWriter(patentCase).putCaseRecord(rootDecisionOperation.context, workspace, record('case.decision', {
    decisionId,
    operationId: rootDecisionOperation.context.operationId,
    decision: 'accept',
    candidateIds: [candidateId],
    baseDecisionIds: [],
    selectedRevisionIds: [],
    rejectedRevisionIds: [],
  }))
  const childDecisionOperation = await patentCase.beginOperation(operation('case.decision'))
  await createCaseHostWriter(patentCase).putCaseRecord(childDecisionOperation.context, workspace, record('case.decision', {
    decisionId: childDecisionId,
    operationId: childDecisionOperation.context.operationId,
    decision: 'accept',
    candidateIds: [candidateId],
    baseDecisionIds: [decisionId],
    selectedRevisionIds: [revisionId],
  }))

  const restrictionOperation = await patentCase.beginOperation(operation('case.restriction'))
  const rootRestriction = record('case.restriction', {
    restrictionId: 'restriction_11111111111111111111111111111111',
    generation: 1,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules: [{ ruleId: 'r1', effect: 'deny', action: 'model.call' }],
    operationId: restrictionOperation.context.operationId,
  })
  await createCaseHostWriter(patentCase).putCaseRecord(restrictionOperation.context, workspace, rootRestriction)
  const relaxOperation = await patentCase.beginOperation(operation('case.restriction'))
  await createCaseHostWriter(patentCase).putCaseRecord(relaxOperation.context, workspace, record('case.restriction', {
    restrictionId: 'restriction_22222222222222222222222222222222',
    generation: 2,
    parentRestrictionIds: [canonicalDigest(rootRestriction)],
    mode: 'relax',
    rules: [],
    replacedRuleIds: ['r1'],
    authorizationRef: 'authorization:test',
    operationId: relaxOperation.context.operationId,
  }))

  const requirementOperation = await patentCase.beginOperation(operation('case.requirement'))
  await createCaseHostWriter(patentCase).putCaseRecord(requirementOperation.context, workspace, record('case.requirement', {
    requirementId,
    purpose: 'integration',
    capability: 'patent-writing-check',
    implementationVersion: '1',
    ruleVersion: '1',
    domainTypes: ['patent-writing'],
    operationId: requirementOperation.context.operationId,
  }))
  return built
}

describe('complete case backup and isolated restore', () => {
  it('exports a complete backup, verifies it, and restores into an isolated directory', async () => {
    const { workspace, restoreWorkspace, deviceRoot, support } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace, restoreWorkspace])
    await buildCase(patentCase, workspace, { requires: ['future.backup.v1'] })
    const backupRoot = join(support, 'backup')
    const exported = await patentCase.exportCasePackage(workspace, matterId, backupRoot)
    expect(exported.backupRoot).toBe(await realpath(backupRoot))
    expect(exported.manifest).toMatchObject({ schemaVersion: 1, kind: 'patent-case.backup', matterId })
    expect(exported.manifest.files.length).toBeGreaterThan(0)
    expect(await patentCase.verifyCaseBackup(backupRoot)).toEqual(exported.manifest)
    expect(await readdir(backupRoot)).toEqual(expect.arrayContaining(['manifest.json', 'package']))

    const restored = await patentCase.restoreCasePackageBackup(backupRoot, restoreWorkspace)
    expect(restored).toMatchObject({ matterId, sourceDigest: exported.manifest.sourceDigest })
    expect(restored.restoreRoot.startsWith(join(resolveWorkspaceRoot(restoreWorkspace), '_patent-case', 'restores') + '/')).toBe(true)
    expect(await readdir(join(restoreWorkspace, '_patent-case'))).toEqual(['restores'])
    expect(await readFile(join(restored.restoreRoot, 'manifest.json'), 'utf8'))
      .toBe(await readFile(join(backupRoot, 'manifest.json'), 'utf8'))
    expect((await patentCase.readCaseProjection(workspace, matterId, {
      capabilities: ['future.backup.v1'],
    })).commits[0]?.status).toBe('ready')

    const token = '1'.repeat(16)
    const fixed = await restoreCaseBackup(backupRoot, restoreWorkspace, token)
    expect(fixed.restoreRoot.endsWith(`-${token}`)).toBe(true)
    await expect(restoreCaseBackup(backupRoot, restoreWorkspace, token))
      .rejects.toMatchObject({ code: 'RESTORE_CONFLICT' })
    await expect(restoreCaseBackup(backupRoot, restoreWorkspace, 'bad'))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('allows valid clearing with absent or corrupt non-required objects', async () => {
    for (const corrupt of [false, true]) {
      const { workspace, deviceRoot, support } = await rootsForTest()
      const patentCase = await service(deviceRoot, [workspace])
      const built = await buildCase(patentCase, workspace, { object: false, commit: false })
      if (corrupt) {
        await mkdir(dirname(built.objectPath), { recursive: true })
        await writeFile(built.objectPath, 'corrupt cleared object')
      }
      const clear = await patentCase.beginOperation(operation('case.clear'))
      await createCaseHostWriter(patentCase).putCaseRecord(clear.context, workspace, record('case.clearing', {
        clearingId: 'clearing_11111111111111111111111111111111',
        operationId: clear.context.operationId,
        objectDigests: [built.digest],
        reason: '已移除的中间内容',
        effectiveAt: '2026-12-20T00:00:00.000Z',
        authorizedBy: '测试用户',
      }))
      const backupRoot = join(support, corrupt ? 'corrupt-cleared' : 'missing-cleared')
      await expect(patentCase.exportCasePackage(workspace, matterId, backupRoot)).resolves.toMatchObject({
        manifest: { matterId },
      })
      await expect(patentCase.verifyCaseBackup(backupRoot)).resolves.toMatchObject({ matterId })
    }
  })

  it('refuses incomplete or corrupt packages before writing a backup', async () => {
    const incomplete = async (
      mutate: (state: Awaited<ReturnType<typeof buildCase>>) => Promise<void>,
      options: { object?: boolean; commit?: boolean } = {},
    ) => {
      const { workspace, deviceRoot, support } = await rootsForTest()
      const patentCase = await service(deviceRoot, [workspace])
      const built = await buildCase(patentCase, workspace, options)
      await mutate(built)
      await expect(patentCase.exportCasePackage(workspace, matterId, join(support, 'backup')))
        .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })
    }

    await incomplete(async ({ packageRoot }) => { await writeFile(join(packageRoot, 'stray'), 'x') })
    await incomplete(async ({ packageRoot }) => {
      const dir = join(packageRoot, 'records', 'case.resource')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${'a'.repeat(64)}.json`), Buffer.from([0xff]))
    })
    await incomplete(async ({ packageRoot }) => {
      const dir = join(packageRoot, 'records', 'case.resource')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'bad.json'), '{}')
    })
    await incomplete(async ({ packageRoot }) => {
      const dir = join(packageRoot, 'records', 'case.resource')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${'b'.repeat(64)}.json`), '{}')
    })
    await incomplete(async ({ packageRoot }) => {
      const source = (await readdir(join(packageRoot, 'records', 'case.resource')))[0] as string
      const bytes = await readFile(join(packageRoot, 'records', 'case.resource', source))
      await writeFile(join(packageRoot, 'records', 'case.resource', `${'c'.repeat(64)}.json`), bytes)
    })
    await incomplete(async ({ packageRoot }) => {
      const bootstrapFile = (await readdir(join(packageRoot, 'bootstrap')))[0] as string
      const bytes = await readFile(join(packageRoot, 'bootstrap', bootstrapFile))
      await mkdir(join(packageRoot, 'commits'), { recursive: true })
      await writeFile(join(packageRoot, 'commits', bootstrapFile), bytes)
    })
    await incomplete(async ({ objectPath: path }) => { await writeFile(path, 'damaged object') })
    await incomplete(async () => {}, { object: false, commit: false })
    await incomplete(async ({ packageRoot, revision }) => {
      const commit = record('case.commit', {
        operationId: 'operation_99999999999999999999999999999999',
        parentCommitIds: [`sha256:${'e'.repeat(64)}`],
        revisions: [{ resourceId, revisionId }],
        recordRefs: [canonicalDigest(revision)],
        restrictionGeneration: 0,
      }, { createdAt: '2026-12-20T00:01:00.000Z' })
      const digest = canonicalDigest(commit)
      await mkdir(join(packageRoot, 'commits'), { recursive: true })
      await writeFile(join(packageRoot, 'commits', `${digest.slice(7)}.json`), canonicalizeJson(commit))
    }, { commit: false })

    const mismatchRoot = await rootsForTest()
    const mismatchService = await service(mismatchRoot.deviceRoot, [mismatchRoot.workspace])
    const mismatch = await buildReferencedCase(mismatchService, mismatchRoot.workspace)
    const mismatchedCommit = record('case.commit', {
      operationId: 'operation_88888888888888888888888888888888',
      parentCommitIds: [],
      revisions: [{ resourceId: secondResourceId, revisionId }],
      recordRefs: [canonicalDigest(mismatch.revision)],
      restrictionGeneration: 0,
    }, { createdAt: '2026-12-20T00:02:00.000Z' })
    const mismatchedDigest = canonicalDigest(mismatchedCommit)
    await writeFile(
      join(mismatch.packageRoot, 'commits', `${mismatchedDigest.slice(7)}.json`),
      canonicalizeJson(mismatchedCommit),
    )
    await expect(mismatchService.exportCasePackage(
      mismatchRoot.workspace,
      matterId,
      join(mismatchRoot.support, 'mismatch'),
    )).rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })
  })

  it('checks complete protocol references and bootstrap matter identity', async () => {
    const completeRoot = await rootsForTest()
    const completeService = await service(completeRoot.deviceRoot, [completeRoot.workspace])
    await buildReferencedCase(completeService, completeRoot.workspace)
    const completeBackup = join(completeRoot.support, 'complete')
    await expect(completeService.exportCasePackage(completeRoot.workspace, matterId, completeBackup))
      .resolves.toMatchObject({ manifest: { matterId } })
    await expect(completeService.verifyCaseBackup(completeBackup)).resolves.toMatchObject({ matterId })

    const danglingRoot = await rootsForTest()
    const danglingService = await service(danglingRoot.deviceRoot, [danglingRoot.workspace])
    const danglingBuilt = await buildReferencedCase(danglingService, danglingRoot.workspace)
    const domainDigest = canonicalDigest(record('patent.writing.analysis', { ok: true }))
    await rm(join(danglingBuilt.packageRoot, 'records', 'patent.writing.analysis', `${domainDigest.slice(7)}.json`))
    await expect(danglingService.exportCasePackage(danglingRoot.workspace, matterId, join(danglingRoot.support, 'dangling')))
      .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })

    const matterRoot = await rootsForTest()
    const matterService = await service(matterRoot.deviceRoot, [matterRoot.workspace])
    const matterBuilt = await buildCase(matterService, matterRoot.workspace)
    const foreignBootstrap = record('case.bootstrap', {
      matterId: otherMatterId,
      source: { kind: 'new' },
      operationId: 'operation_99999999999999999999999999999999',
    })
    const foreignDigest = canonicalDigest(foreignBootstrap)
    await writeFile(
      join(matterBuilt.packageRoot, 'bootstrap', `${foreignDigest.slice(7)}.json`),
      canonicalizeJson(foreignBootstrap),
    )
    await expect(matterService.exportCasePackage(matterRoot.workspace, matterId, join(matterRoot.support, 'matter')))
      .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })
  })

  it('validates destination safety and backup tree write conflicts', async () => {
    const { workspace, deviceRoot, support } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const built = await buildCase(patentCase, workspace)
    await expect(patentCase.exportCasePackage(workspace, matterId, ''))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.exportCasePackage(workspace, matterId, join(built.packageRoot, 'backup')))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const otherPackageDestination = join(workspace, '_patent-case', 'packages', otherMatterId, 'backup')
    await expect(patentCase.exportCasePackage(workspace, matterId, otherPackageDestination))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(stat(otherPackageDestination)).rejects.toMatchObject({ code: 'ENOENT' })
    if (process.platform !== 'win32') {
      const packagesLink = join(support, 'packages-link')
      await symlink(join(workspace, '_patent-case', 'packages'), packagesLink, 'dir')
      await expect(patentCase.exportCasePackage(
        workspace,
        matterId,
        join(packagesLink, otherMatterId, 'backup'),
      )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
      const readonlyParent = join(support, 'readonly-parent')
      await mkdir(readonlyParent)
      await chmod(readonlyParent, 0o500)
      await expect(patentCase.exportCasePackage(workspace, matterId, join(readonlyParent, 'backup')))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      await chmod(readonlyParent, 0o700)
    }

    const existing = join(support, 'existing')
    await mkdir(existing)
    await expect(patentCase.exportCasePackage(workspace, matterId, existing))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const blocked = join(support, 'blocked')
    await writeFile(blocked, 'file')
    await expect(patentCase.exportCasePackage(workspace, matterId, join(blocked, 'backup')))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(patentCase.exportCasePackage(workspace, matterId, join(support, 'x'.repeat(300))))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    const invalidWorkspaceRoot = await rootsForTest()
    const invalidWorkspace = join(invalidWorkspaceRoot.support, 'file-workspace')
    await writeFile(invalidWorkspace, 'not a directory')
    const invalidWorkspaceService = await service(invalidWorkspaceRoot.deviceRoot, [
      invalidWorkspaceRoot.workspace,
      invalidWorkspace,
    ])
    await buildCase(invalidWorkspaceService, invalidWorkspaceRoot.workspace)
    await expect(invalidWorkspaceService.exportCasePackage(
      invalidWorkspaceRoot.workspace,
      matterId,
      join(invalidWorkspaceRoot.support, 'backup'),
    )).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    const backupRoot = join(support, 'good')
    const exported = await patentCase.exportCasePackage(workspace, matterId, backupRoot)
    const verified = await verifyBackupDirectory(backupRoot)
    await expect(exportCaseBackup(verified.snapshot, built.packageRoot, ''))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(exportCaseBackup(verified.snapshot, built.packageRoot, '   '))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    if (process.platform !== 'win32') {
      const packageLink = join(support, 'package-link')
      await symlink(built.packageRoot, packageLink, 'dir')
      await expect(exportCaseBackup(verified.snapshot, built.packageRoot, join(packageLink, 'backup')))
        .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    }
    const collisionRoot = join(support, 'collision')
    await mkdir(collisionRoot)
    const first = verified.snapshot.files[0] as (typeof verified.snapshot.files)[number]
    const collisionPath = join(collisionRoot, 'package', ...first.relativePath.split('/'))
    await mkdir(dirname(collisionPath), { recursive: true })
    await writeFile(collisionPath, first.bytes)
    await expect(writeCaseBackupTree(collisionRoot, verified.snapshot.files, exported.manifest))
      .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })

    const manifestCollision = join(support, 'manifest-collision')
    await mkdir(manifestCollision)
    await writeFile(join(manifestCollision, 'manifest.json'), 'existing')
    await expect(writeCaseBackupTree(manifestCollision, verified.snapshot.files, exported.manifest))
      .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })

    const fileRoot = join(support, 'file-root')
    await writeFile(fileRoot, 'not a directory')
    await expect(writeCaseBackupTree(fileRoot, verified.snapshot.files, exported.manifest))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('confines backup exports to configured export roots and rejects escape aliases', async () => {
    const { workspace, restoreWorkspace, deviceRoot, support } = await rootsForTest()
    const exportRoot = join(support, 'exports')
    await mkdir(exportRoot)
    const patentCase = await service(deviceRoot, [workspace, restoreWorkspace], [exportRoot, workspace])
    await buildCase(patentCase, workspace)

    const backupRoot = join(exportRoot, 'backup')
    const exported = await patentCase.exportCasePackage(workspace, matterId, backupRoot)
    expect(exported.backupRoot).toBe(await realpath(backupRoot))

    const crossWorkspaceDestination = join(restoreWorkspace, 'cross-workspace')
    await expect(patentCase.exportCasePackage(workspace, matterId, crossWorkspaceDestination))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(stat(crossWorkspaceDestination)).rejects.toMatchObject({ code: 'ENOENT' })

    const existing = join(exportRoot, 'existing')
    await mkdir(existing)
    await expect(patentCase.exportCasePackage(workspace, matterId, existing))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const protectedDestination = join(workspace, '_patent-case', 'packages', otherMatterId, 'backup')
    await expect(patentCase.exportCasePackage(workspace, matterId, protectedDestination))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(stat(protectedDestination)).rejects.toMatchObject({ code: 'ENOENT' })

    if (process.platform !== 'win32') {
      const escape = join(exportRoot, 'escape')
      await symlink(restoreWorkspace, escape, 'dir')
      const escapedDestination = join(escape, 'escaped-backup')
      await expect(patentCase.exportCasePackage(workspace, matterId, escapedDestination))
        .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      await expect(stat(join(restoreWorkspace, 'escaped-backup'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('rejects malformed, tampered, or incomplete backups during verification', async () => {
    const { workspace, deviceRoot, support } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await buildCase(patentCase, workspace)
    const good = join(support, 'good')
    await patentCase.exportCasePackage(workspace, matterId, good)
    const manifestText = await readFile(join(good, 'manifest.json'), 'utf8')
    type MutableBackupFile = { relativePath: string; digest: Digest; byteLength: number }
    type MutableManifest = {
      schemaVersion: 1
      kind: 'patent-case.backup'
      matterId: MatterId
      createdAt: string
      sourceDigest: Digest
      files: MutableBackupFile[]
    }
    const manifest = JSON.parse(manifestText) as MutableManifest
    const verifyBad = async (root: string) => {
      await expect(patentCase.verifyCaseBackup(root)).rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })
    }

    await verifyBad(join(support, 'missing'))
    const empty = join(support, 'empty')
    await mkdir(empty)
    await verifyBad(empty)
    const extra = join(support, 'extra')
    const extraExport = await patentCase.exportCasePackage(workspace, matterId, extra)
    expect(extraExport.manifest.matterId).toBe(matterId)
    await writeFile(join(extra, 'extra.txt'), 'unexpected')
    await verifyBad(extra)
    const manifestDirectory = join(support, 'manifest-dir')
    await mkdir(join(manifestDirectory, 'manifest.json'), { recursive: true })
    await mkdir(join(manifestDirectory, 'package'), { recursive: true })
    await verifyBad(manifestDirectory)
    const packageFile = join(support, 'package-file')
    await mkdir(packageFile)
    await writeFile(join(packageFile, 'manifest.json'), manifestText)
    await writeFile(join(packageFile, 'package'), 'not a directory')
    await verifyBad(packageFile)
    const badJson = join(support, 'bad-json')
    await mkdir(join(badJson, 'package'), { recursive: true })
    await writeFile(join(badJson, 'manifest.json'), '{')
    await verifyBad(badJson)
    const badSchema = join(support, 'bad-schema')
    await mkdir(join(badSchema, 'package'), { recursive: true })
    await writeFile(join(badSchema, 'manifest.json'), '{}')
    await verifyBad(badSchema)
    const missingPackage = join(support, 'missing-package')
    await mkdir(missingPackage)
    await writeFile(join(missingPackage, 'manifest.json'), manifestText)
    await verifyBad(missingPackage)
    if (process.platform !== 'win32') {
      const unreadablePackage = join(support, 'unreadable-package')
      await mkdir(join(unreadablePackage, 'package'), { recursive: true })
      await writeFile(join(unreadablePackage, 'manifest.json'), manifestText)
      await chmod(join(unreadablePackage, 'package'), 0o000)
      await verifyBad(unreadablePackage)
      await chmod(join(unreadablePackage, 'package'), 0o700)
    }

    const variants: Array<(candidate: MutableManifest) => void> = [
      (candidate) => { candidate.files.pop() },
      (candidate) => { candidate.files[1] = candidate.files[0] as MutableBackupFile },
      (candidate) => { (candidate.files[0] as MutableBackupFile).relativePath = `bootstrap/${'0'.repeat(64)}.json` },
      (candidate) => { (candidate.files[0] as MutableBackupFile).digest = `sha256:${'0'.repeat(64)}` as Digest },
      (candidate) => { (candidate.files[0] as MutableBackupFile).byteLength += 1 },
      (candidate) => { candidate.sourceDigest = `sha256:${'0'.repeat(64)}` as Digest },
    ]
    for (const [index, mutate] of variants.entries()) {
      const root = join(support, `variant-${index}`)
      const copyRoot = join(root, 'backup')
      await patentCase.exportCasePackage(workspace, matterId, copyRoot)
      const candidate = structuredClone(manifest)
      mutate(candidate)
      await writeFile(join(copyRoot, 'manifest.json'), JSON.stringify(candidate))
      await verifyBad(copyRoot)
    }

    const tampered = join(support, 'tampered')
    await patentCase.exportCasePackage(workspace, matterId, tampered)
    const targetFile = manifest.files.find(file => file.relativePath.startsWith('objects/')) as CaseBackupManifest['files'][number]
    await writeFile(join(tampered, 'package', ...targetFile.relativePath.split('/')), 'tampered')
    await verifyBad(tampered)

    const missingObject = join(support, 'missing-object')
    await patentCase.exportCasePackage(workspace, matterId, missingObject)
    await rm(join(missingObject, 'package', ...targetFile.relativePath.split('/')))
    await verifyBad(missingObject)
  })

  it('rejects non-directory or symlinked restore parents', async () => {
    const { workspace, restoreWorkspace, deviceRoot, support } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace, restoreWorkspace])
    await buildCase(patentCase, workspace)
    const backupRoot = join(support, 'backup')
    await patentCase.exportCasePackage(workspace, matterId, backupRoot)
    await mkdir(join(restoreWorkspace, '_patent-case'), { recursive: true })
    await writeFile(join(restoreWorkspace, '_patent-case', 'restores'), 'not a directory')
    await expect(patentCase.restoreCasePackageBackup(backupRoot, restoreWorkspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    if (process.platform !== 'win32') {
      const symlinkRoot = await rootsForTest()
      const symlinkService = await service(symlinkRoot.deviceRoot, [symlinkRoot.workspace, symlinkRoot.restoreWorkspace])
      await buildCase(symlinkService, symlinkRoot.workspace)
      const symlinkBackup = join(symlinkRoot.support, 'backup')
      await symlinkService.exportCasePackage(symlinkRoot.workspace, matterId, symlinkBackup)
      const outside = join(symlinkRoot.support, 'outside')
      await mkdir(outside)
      await mkdir(join(symlinkRoot.restoreWorkspace, '_patent-case'), { recursive: true })
      await symlink(outside, join(symlinkRoot.restoreWorkspace, '_patent-case', 'restores'), 'dir')
      await expect(symlinkService.restoreCasePackageBackup(symlinkBackup, symlinkRoot.restoreWorkspace))
        .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      expect(await readdir(outside)).toEqual([])

      const unreadableRoot = await rootsForTest()
      const unreadableService = await service(unreadableRoot.deviceRoot, [
        unreadableRoot.workspace,
        unreadableRoot.restoreWorkspace,
      ])
      await buildCase(unreadableService, unreadableRoot.workspace)
      const unreadableBackup = join(unreadableRoot.support, 'backup')
      await unreadableService.exportCasePackage(unreadableRoot.workspace, matterId, unreadableBackup)
      const patentCaseRoot = join(unreadableRoot.restoreWorkspace, '_patent-case')
      await mkdir(patentCaseRoot)
      await chmod(patentCaseRoot, 0o000)
      await expect(unreadableService.restoreCasePackageBackup(unreadableBackup, unreadableRoot.restoreWorkspace))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      await chmod(patentCaseRoot, 0o700)
    }
  })
})

describe('backup activation into an active case', () => {
  it('activates a verified backup in a new workspace and replays without changing the package', async () => {
    const source = await rootsForTest()
    const sourceCase = await service(source.deviceRoot, [source.workspace])
    const built = await buildCase(sourceCase, source.workspace)
    const backupRoot = join(source.support, 'backup')
    const exported = await sourceCase.exportCasePackage(source.workspace, matterId, backupRoot)

    const target = await rootsForTest()
    const targetCase = await service(target.deviceRoot, [target.workspace, target.restoreWorkspace])
    const restored = await targetCase.restoreCasePackageBackup(backupRoot, target.restoreWorkspace)
    const activation = await targetCase.activateCasePackageBackup(restored.restoreRoot, target.workspace)
    const targetWorkspace = resolveWorkspaceRoot(target.workspace)
    expect(activation).toEqual({
      matterId,
      workspaceRoot: targetWorkspace,
      sourceDigest: exported.manifest.sourceDigest,
      status: 'activated',
    })

    const packageRoot = join(target.workspace, '_patent-case', 'packages', matterId)
    expect((await readdir(packageRoot)).sort()).toEqual(['bootstrap', 'commits', 'objects', 'records'])
    const anchorPath = join(target.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`)
    expect(JSON.parse(await readFile(anchorPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      matterId,
      workspaceRoot: targetWorkspace,
    })
    expect(await targetCase.listAuthorizedCases(target.workspace)).toEqual([matterId])
    expect((await targetCase.readCaseProjection(target.workspace, matterId)).commits[0]?.status).toBe('ready')
    expect(Buffer.from((await targetCase.readCaseObject(target.workspace, matterId, built.digest)).bytes).toString('utf8'))
      .toBe('complete case bytes')

    const materialize = await targetCase.beginOperation(operation('case.materialize'))
    await expect(targetCase.materializeCaseRevision(materialize.context, target.workspace, {
      resourceId,
      revisionId,
      relativePath: 'restored.txt',
    })).resolves.toMatchObject({ status: 'written' })
    expect(await readFile(join(target.workspace, 'restored.txt'), 'utf8')).toBe('complete case bytes')

    const beforeReplay = await targetCase.exportCasePackage(
      target.workspace,
      matterId,
      join(target.support, 'before-replay'),
    )
    const replay = await targetCase.activateCasePackageBackup(backupRoot, target.workspace)
    expect(replay).toEqual({
      matterId,
      workspaceRoot: targetWorkspace,
      sourceDigest: exported.manifest.sourceDigest,
      status: 'existing',
    })
    const afterReplay = await targetCase.exportCasePackage(
      target.workspace,
      matterId,
      join(target.support, 'after-replay'),
    )
    expect(afterReplay.manifest.sourceDigest).toBe(beforeReplay.manifest.sourceDigest)
    expect(await targetCase.verifyCaseBackup(backupRoot)).toEqual(exported.manifest)
  })

  it('refuses to overwrite an active case and keeps backup clearing state isolated', async () => {
    const source = await rootsForTest()
    const sourceCase = await service(source.deviceRoot, [source.workspace])
    const builtA = await buildCase(sourceCase, source.workspace, { object: false, commit: false })
    const clear = await sourceCase.beginOperation(operation('case.clear'))
    await createCaseHostWriter(sourceCase).putCaseRecord(clear.context, source.workspace, record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: clear.context.operationId,
      objectDigests: [builtA.digest],
      reason: '已移除的中间内容',
      effectiveAt: '2026-12-20T00:00:00.000Z',
      authorizedBy: '测试用户',
    }))
    const backupRoot = join(source.support, 'clearing-backup')
    await sourceCase.exportCasePackage(source.workspace, matterId, backupRoot)

    const target = await rootsForTest()
    const targetCase = await service(target.deviceRoot, [target.workspace])
    const builtB = await buildCase(targetCase, target.workspace)
    const before = await targetCase.exportCasePackage(target.workspace, matterId, join(target.support, 'before'))
    await expect(targetCase.activateCasePackageBackup(backupRoot, target.workspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const after = await targetCase.exportCasePackage(target.workspace, matterId, join(target.support, 'after'))
    expect(after.manifest.sourceDigest).toBe(before.manifest.sourceDigest)
    const activeProjection = await targetCase.readCaseProjection(target.workspace, matterId)
    expect(activeProjection.records.some(item => item.status === 'valid' && item.record.kind === 'case.clearing')).toBe(false)
    expect(activeProjection.contents.find(item => item.digest === builtB.digest)?.status).toBe('available')
    expect(Buffer.from((await targetCase.readCaseObject(target.workspace, matterId, builtB.digest)).bytes).toString('utf8'))
      .toBe('complete case bytes')

    const fresh = await rootsForTest()
    const freshCase = await service(fresh.deviceRoot, [fresh.workspace])
    await expect(freshCase.activateCasePackageBackup(backupRoot, fresh.workspace))
      .resolves.toMatchObject({ matterId, status: 'activated' })
    const freshProjection = await freshCase.readCaseProjection(fresh.workspace, matterId)
    expect(freshProjection.records.some(item => item.status === 'valid' && item.record.kind === 'case.clearing')).toBe(true)
    expect(freshProjection.contents.find(item => item.digest === builtA.digest)?.status).toBe('cleared')
    await expect(freshCase.readCaseObject(fresh.workspace, matterId, builtA.digest))
      .rejects.toMatchObject({ code: 'CONTENT_CLEARED' })
  })

  it('refuses activation for an existing anchor location or an invalid destination', async () => {
    const source = await rootsForTest()
    const sourceCase = await service(source.deviceRoot, [source.workspace, source.restoreWorkspace])
    await buildCase(sourceCase, source.workspace)
    const backupRoot = join(source.support, 'backup')
    await sourceCase.exportCasePackage(source.workspace, matterId, backupRoot)

    await expect(sourceCase.activateCasePackageBackup(backupRoot, source.restoreWorkspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readdir(source.restoreWorkspace)).toEqual([])

    const invalid = await rootsForTest()
    const invalidCase = await service(invalid.deviceRoot, [invalid.workspace])
    const invalidPackageRoot = join(invalid.workspace, '_patent-case', 'packages', matterId)
    await mkdir(dirname(invalidPackageRoot), { recursive: true })
    await writeFile(invalidPackageRoot, 'not a package directory')
    await expect(invalidCase.activateCasePackageBackup(backupRoot, invalid.workspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readFile(invalidPackageRoot, 'utf8')).toBe('not a package directory')
    await expect(readFile(join(invalid.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const orphan = await rootsForTest()
    const orphanCase = await service(orphan.deviceRoot, [orphan.workspace])
    const orphanAnchor = join(orphan.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`)
    await mkdir(dirname(orphanAnchor), { recursive: true })
    await writeFile(orphanAnchor, canonicalizeJson({ schemaVersion: 1, matterId, workspaceRoot: orphan.workspace }))
    await expect(orphanCase.activateCasePackageBackup(backupRoot, orphan.workspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(stat(join(orphan.workspace, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('recovers an unanchored identical package and refuses an unanchored different package', async () => {
    const source = await rootsForTest()
    const sourceCase = await service(source.deviceRoot, [source.workspace])
    await buildCase(sourceCase, source.workspace)
    const backupRoot = join(source.support, 'backup')
    const exported = await sourceCase.exportCasePackage(source.workspace, matterId, backupRoot)
    const sourcePackage = join(source.workspace, '_patent-case', 'packages', matterId)

    const identical = await rootsForTest()
    const identicalPackage = join(identical.workspace, '_patent-case', 'packages', matterId)
    await mkdir(dirname(identicalPackage), { recursive: true })
    await cp(sourcePackage, identicalPackage, { recursive: true })
    const identicalCase = await service(identical.deviceRoot, [identical.workspace])
    await expect(identicalCase.activateCasePackageBackup(backupRoot, identical.workspace))
      .resolves.toMatchObject({ matterId, status: 'activated', sourceDigest: exported.manifest.sourceDigest })
    await expect(readFile(join(identical.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .resolves.toContain(identical.workspace)

    const different = await rootsForTest()
    const differentCase = await service(different.deviceRoot, [different.workspace])
    await buildCase(differentCase, different.workspace, { content: 'different active content' })
    const differentAnchor = join(different.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`)
    await rm(differentAnchor)
    const differentBefore = await differentCase.exportCasePackage(
      different.workspace,
      matterId,
      join(different.support, 'before'),
    )
    await expect(differentCase.activateCasePackageBackup(backupRoot, different.workspace))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const differentAfter = await differentCase.exportCasePackage(
      different.workspace,
      matterId,
      join(different.support, 'after'),
    )
    expect(differentAfter.manifest.sourceDigest).toBe(differentBefore.manifest.sourceDigest)
    await expect(readFile(differentAnchor, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('fails closed before anchoring when the target cannot become an active package', async () => {
    const source = await rootsForTest()
    const sourceCase = await service(source.deviceRoot, [source.workspace])
    await buildCase(sourceCase, source.workspace)
    const backupRoot = join(source.support, 'backup')
    await sourceCase.exportCasePackage(source.workspace, matterId, backupRoot)

    const blocked = await rootsForTest()
    const blockedCase = await service(blocked.deviceRoot, [blocked.workspace])
    await mkdir(join(blocked.workspace, '_patent-case'), { recursive: true })
    await writeFile(join(blocked.workspace, '_patent-case', 'packages'), 'not a directory')
    await expect(blockedCase.activateCasePackageBackup(backupRoot, blocked.workspace))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(readFile(join(blocked.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const corruptAnchor = await rootsForTest()
    const corruptAnchorCase = await service(corruptAnchor.deviceRoot, [corruptAnchor.workspace])
    const corruptAnchorPath = join(corruptAnchor.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`)
    await mkdir(dirname(corruptAnchorPath), { recursive: true })
    await writeFile(corruptAnchorPath, '{broken')
    await expect(corruptAnchorCase.activateCasePackageBackup(backupRoot, corruptAnchor.workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await expect(stat(join(corruptAnchor.workspace, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    class ThrowingAnchorStore extends LocalWorkspaceAnchorStore {
      override async bind(): Promise<string> {
        throw new Error('anchor failure')
      }
    }
    const throwing = await rootsForTest()
    const throwingAnchor = new ThrowingAnchorStore(throwing.deviceRoot)
    await expect(activateCasePackageBackup(backupRoot, throwing.workspace, {
      deviceRoot: throwing.deviceRoot,
      anchors: throwingAnchor,
    })).rejects.toThrow('anchor failure')
    await expect(stat(join(throwing.workspace, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    if (process.platform !== 'win32') {
      const dangling = await rootsForTest()
      const danglingCase = await service(dangling.deviceRoot, [dangling.workspace])
      await mkdir(join(dangling.workspace, '_patent-case'), { recursive: true })
      await symlink(
        join(dangling.support, 'missing-packages'),
        join(dangling.workspace, '_patent-case', 'packages'),
        'dir',
      )
      await expect(danglingCase.activateCasePackageBackup(backupRoot, dangling.workspace))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      await expect(readFile(join(dangling.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' })

      const readOnly = await rootsForTest()
      const readOnlyCase = await service(readOnly.deviceRoot, [readOnly.workspace])
      const packagesRoot = join(readOnly.workspace, '_patent-case', 'packages')
      await mkdir(packagesRoot, { recursive: true })
      await chmod(packagesRoot, 0o500)
      try {
        await expect(readOnlyCase.activateCasePackageBackup(backupRoot, readOnly.workspace))
          .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
        await expect(stat(join(packagesRoot, matterId))).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(readFile(join(readOnly.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
          .rejects.toMatchObject({ code: 'ENOENT' })
      } finally {
        await chmod(packagesRoot, 0o700)
      }

      const unreadable = await rootsForTest()
      const unreadableCase = await service(unreadable.deviceRoot, [unreadable.workspace])
      const unreadablePackage = join(unreadable.workspace, '_patent-case', 'packages', matterId)
      await mkdir(unreadablePackage, { recursive: true })
      await chmod(unreadablePackage, 0o000)
      try {
        await expect(unreadableCase.activateCasePackageBackup(backupRoot, unreadable.workspace))
          .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
        await expect(readFile(join(unreadable.deviceRoot, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
          .rejects.toMatchObject({ code: 'ENOENT' })
      } finally {
        await chmod(unreadablePackage, 0o700)
      }
    }
  })
})
