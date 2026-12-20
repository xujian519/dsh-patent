import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { MacOsIcloudFileSystem } from '@deepseek-ai/dsh-patent-case/host'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case'
import { canonicalDigest, contentDigest } from '../../../packages/patent/patent-case/src/canonical-json.ts'
import { LocalCasePackage } from '../../../packages/patent/patent-case/src/local-case-store.ts'
import type {
  ActorId,
  DecisionId,
  DeviceId,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  ResourceId,
  RevisionId,
} from '../../../packages/patent/patent-case/src/types.ts'

type Role = 'a' | 'b'
type Branch = 'a' | 'b'

const FIXTURE_TIME = '2026-12-21T00:00:00.000Z'
const encoder = new TextEncoder()

interface Fixture {
  readonly runId: string
  readonly matterId: MatterId
  readonly resourceId: ResourceId
  readonly decisionA: DecisionId
  readonly decisionB: DecisionId
}

interface PackageContext {
  readonly files: MacOsIcloudFileSystem
  readonly pkg: LocalCasePackage
  readonly rootTransfer: Awaited<ReturnType<MacOsIcloudFileSystem['inspectTransfer']>>
  readonly stagingDir: string
}

interface ReadyRevision {
  readonly commitDigest: Digest
  readonly parentCommitIds: readonly Digest[]
  readonly snapshotDigest: Digest
}

function hex32(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32)
}

function fixture(runId: string): Fixture {
  if (!/^[a-z0-9][a-z0-9-]{6,61}[a-z0-9]$/.test(runId)) {
    throw new Error('run must be 8-63 lowercase letters, digits, or hyphens')
  }
  return {
    runId,
    matterId: brandString<MatterId>(`matter_${hex32('matter', runId)}`),
    resourceId: brandString<ResourceId>(`resource_${hex32('resource', runId)}`),
    decisionA: brandString<DecisionId>(`decision_${hex32('decision', runId, 'select-a')}`),
    decisionB: brandString<DecisionId>(`decision_${hex32('decision', runId, 'select-b')}`),
  }
}

function revisionId(value: Fixture, label: string): RevisionId {
  return brandString<RevisionId>(`revision_${hex32('revision', value.runId, label)}`)
}

function operationId(value: Fixture, label: string): OperationId {
  return brandString<OperationId>(`operation_${hex32('operation', value.runId, label)}`)
}

function producer(role: Role): {
  readonly kind: 'service'
  readonly id: string
  readonly version: string
  readonly actorName: string
  readonly actorId: ActorId
  readonly deviceId: DeviceId
} {
  return {
    kind: 'service',
    id: 'dsh-patent-icloud-acceptance',
    version: '1',
    actorName: `Acceptance ${role.toUpperCase()}`,
    actorId: brandString<ActorId>(`actor_${hex32('actor', role)}`),
    deviceId: brandString<DeviceId>(`device_${hex32('device', role)}`),
  }
}

function envelope(kind: string, body: Record<string, unknown>, role: Role) {
  return {
    schemaVersion: 1 as const,
    kind,
    createdAt: FIXTURE_TIME,
    producer: producer(role),
    body,
  }
}

function contentFor(value: Fixture, label: string): Uint8Array {
  return encoder.encode([
    'DSH Patent fictional iCloud acceptance fixture',
    `run=${value.runId}`,
    `revision=${label}`,
    'This file contains no customer or patent material.',
    '',
  ].join('\n'))
}

function revisionRecord(
  value: Fixture,
  revision: RevisionId,
  bytes: Uint8Array,
  parentRevisionIds: readonly RevisionId[],
  role: Role,
) {
  return envelope('case.revision', {
    revisionId: revision,
    resourceId: value.resourceId,
    parentRevisionIds: [...parentRevisionIds],
    snapshotDigest: contentDigest(bytes),
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }, role)
}

function commitRecord(
  value: Fixture,
  role: Role,
  label: string,
  revision: RevisionId,
  revisionDigest: Digest,
  parentCommitIds: readonly Digest[],
) {
  return envelope('case.commit', {
    operationId: operationId(value, `commit-${label}`),
    parentCommitIds: [...parentCommitIds],
    revisions: [{ resourceId: value.resourceId, revisionId: revision }],
    recordRefs: [revisionDigest],
    restrictionGeneration: 0,
  }, role)
}

function decisionRecord(value: Fixture, selected: Branch) {
  const chosen = revisionId(value, selected === 'a' ? 'fork-a' : 'fork-b')
  const other = revisionId(value, selected === 'a' ? 'fork-b' : 'fork-a')
  return envelope('case.decision', {
    decisionId: selected === 'a' ? value.decisionA : value.decisionB,
    operationId: operationId(value, `decision-${selected}`),
    decision: 'select',
    candidateIds: [],
    baseDecisionIds: [],
    selectedRevisionIds: [chosen],
    rejectedRevisionIds: [other],
  }, 'a')
}

async function openPackage(
  workspaceRoot: string,
  value: Fixture,
  evidenceEligible: boolean,
): Promise<PackageContext> {
  const root = realpathSync(resolve(workspaceRoot))
  const files = new MacOsIcloudFileSystem(root)
  const rootTransfer = await files.inspectTransfer(root)
  if (evidenceEligible && rootTransfer.facts.isUbiquitous !== true) {
    throw new Error('acceptance evidence requires a real iCloud Drive workspace; use the dry-run command only for a local self-test')
  }
  const stagingDir = mkdtempSync(join(tmpdir(), 'dsh-patent-icloud-acceptance-'))
  const packageRoot = join(root, '_patent-case', 'packages', value.matterId)
  return {
    files,
    pkg: new LocalCasePackage(value.matterId, packageRoot, stagingDir, files),
    rootTransfer,
    stagingDir,
  }
}

async function withPackage<T>(
  workspaceRoot: string,
  value: Fixture,
  evidenceEligible: boolean,
  action: (context: PackageContext) => Promise<T>,
): Promise<T> {
  const context = await openPackage(workspaceRoot, value, evidenceEligible)
  try {
    return await action(context)
  } finally {
    rmSync(context.stagingDir, { recursive: true, force: true })
  }
}

async function readProjection(context: PackageContext): Promise<PatentCaseProjection | undefined> {
  try {
    return await context.pkg.readProjection()
  } catch (error) {
    if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return undefined
    throw error
  }
}

function readyRevision(
  projection: PatentCaseProjection,
  value: Fixture,
  revision: RevisionId,
): ReadyRevision | undefined {
  const matches = projection.records.flatMap((record) => {
    if (record.status !== 'valid' || record.record.kind !== 'case.commit') return []
    if (!record.record.body.revisions.some(item => item.resourceId === value.resourceId
      && item.revisionId === revision)) return []
    const state = projection.commits.find(item => item.recordId === record.id)
    if (state === undefined) return []
    return [{ state, body: record.record.body }]
  })
  if (matches.length > 1) {
    throw new Error(`multiple commits reference ${revision}; the acceptance run is ambiguous`)
  }
  const match = matches[0]
  if (match === undefined || match.state.status !== 'ready') return undefined
  const revisions = projection.records.filter((record) => {
    if (record.status !== 'valid' || record.record.kind !== 'case.revision') return false
    return record.record.body.revisionId === revision && record.record.body.resourceId === value.resourceId
  })
  if (revisions.length > 1) {
    throw new Error(`multiple revision records declare ${revision}; the acceptance run is ambiguous`)
  }
  const revisionRecord = revisions[0]
  if (revisionRecord?.status !== 'valid' || revisionRecord.record.kind !== 'case.revision') return undefined
  const content = projection.contents.find(item => item.digest === revisionRecord.record.body.snapshotDigest)
  if (content?.status !== 'available') return undefined
  return {
    commitDigest: match.state.recordId,
    parentCommitIds: match.body.parentCommitIds,
    snapshotDigest: revisionRecord.record.body.snapshotDigest,
  }
}

async function waitFor<T>(
  description: string,
  timeoutSeconds: number,
  read: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + timeoutSeconds * 1000
  let lastError: unknown
  while (true) {
    try {
      const value = await read()
      if (value !== undefined) return value
    } catch (error) {
      lastError = error
    }
    if (Date.now() >= deadline) {
      const suffix = lastError instanceof Error ? `: ${lastError.message}` : ''
      throw new Error(`timed out waiting for ${description}${suffix}`)
    }
    await new Promise(done => setTimeout(done, 1000))
  }
}

async function waitForRevision(
  context: PackageContext,
  value: Fixture,
  revision: RevisionId,
  timeoutSeconds: number,
): Promise<ReadyRevision> {
  return await waitFor(`revision ${revision}`, timeoutSeconds, async () => {
    const projection = await readProjection(context)
    return projection === undefined ? undefined : readyRevision(projection, value, revision)
  })
}

function assertForkHeads(projection: PatentCaseProjection, value: Fixture) {
  const resource = projection.resources.find(item => item.resourceId === value.resourceId)
  if (resource === undefined) throw new Error('missing resource while checking the retained branches')
  const heads = resource.heads.map(item => item.revisionId).sort()
  const expected = [revisionId(value, 'fork-a'), revisionId(value, 'fork-b')].sort()
  if (heads.length !== 2 || heads[0] !== expected[0] || heads[1] !== expected[1]) {
    throw new Error(`the two offline branches were not retained as the only resource heads: observed ${heads.join(', ')}`)
  }
  if (!resource.requiresResolution) throw new Error('two retained heads did not request user resolution')
  return resource
}

async function publishRevision(
  context: PackageContext,
  value: Fixture,
  role: Role,
  label: string,
  revision: RevisionId,
  parentRevisionIds: readonly RevisionId[],
  parentCommitIds: readonly Digest[],
) {
  const bytes = contentFor(value, label)
  const revisionValue = revisionRecord(value, revision, bytes, parentRevisionIds, role)
  await context.pkg.putObject(bytes)
  await context.pkg.putRecord(revisionValue)
  const result = await context.pkg.publishCommit(commitRecord(
    value,
    role,
    label,
    revision,
    canonicalDigest(revisionValue),
    parentCommitIds,
  ))
  return {
    revisionId: revision,
    snapshotDigest: contentDigest(bytes),
    commitDigest: result.digest,
    writeStatus: result.status,
  }
}

function ensureEmptyDedicatedRoot(workspaceRoot: string): string {
  const root = resolve(workspaceRoot)
  if (existsSync(root)) {
    if (!statSync(root).isDirectory()) throw new Error('acceptance workspace must be a directory')
    if (readdirSync(root).some(name => name !== '.DS_Store')) {
      throw new Error('seed requires a new or empty dedicated folder; it never adopts an existing workspace')
    }
  } else {
    mkdirSync(root, { recursive: true })
  }
  return realpathSync(root)
}

function receipt(
  step: string,
  value: Fixture,
  role: Role,
  evidenceEligible: boolean,
  rootTransfer: PackageContext['rootTransfer'],
  result: Record<string, unknown>,
) {
  return {
    probe: 'dsh-patent-icloud-acceptance/v1',
    step,
    passed: true,
    evidenceEligible,
    runId: value.runId,
    matterId: value.matterId,
    role,
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    osRelease: release(),
    node: process.version,
    rootTransfer: {
      state: rootTransfer.state,
      remoteAvailability: rootTransfer.remoteAvailability,
    },
    result,
  }
}

async function seed(workspaceRoot: string, value: Fixture, timeoutSeconds: number, evidenceEligible: boolean) {
  const root = ensureEmptyDedicatedRoot(workspaceRoot)
  return await withPackage(root, value, evidenceEligible, async (context) => {
    const bootstrap = envelope('case.bootstrap', {
      matterId: value.matterId,
      source: { kind: 'new' },
      operationId: operationId(value, 'seed'),
    }, 'a')
    const resource = envelope('case.resource', {
      resourceId: value.resourceId,
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: operationId(value, 'seed'),
    }, 'a')
    await context.pkg.putRecord(bootstrap)
    await context.pkg.putRecord(resource)
    const baseRevision = revisionId(value, 'base')
    const published = await publishRevision(context, value, 'a', 'base', baseRevision, [], [])
    const observed = await waitForRevision(context, value, baseRevision, timeoutSeconds)
    const expected = contentDigest(contentFor(value, 'base'))
    if (observed.snapshotDigest !== expected || published.snapshotDigest !== expected) {
      throw new Error('base revision digest did not match its complete bytes')
    }
    return receipt('seed', value, 'a', evidenceEligible, context.rootTransfer, {
      baseRevisionId: baseRevision,
      snapshotDigest: expected,
      commitDigest: observed.commitDigest,
      writeStatus: published.writeStatus,
    })
  })
}

async function continueFromBase(workspaceRoot: string, value: Fixture, timeoutSeconds: number, evidenceEligible: boolean) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const baseRevision = revisionId(value, 'base')
    const base = await waitForRevision(context, value, baseRevision, timeoutSeconds)
    const sequentialRevision = revisionId(value, 'sequential-b')
    const published = await publishRevision(
      context,
      value,
      'b',
      'sequential-b',
      sequentialRevision,
      [baseRevision],
      [base.commitDigest],
    )
    const observed = await waitForRevision(context, value, sequentialRevision, timeoutSeconds)
    if (observed.parentCommitIds.length !== 1 || observed.parentCommitIds[0] !== base.commitDigest) {
      throw new Error('B continuation does not have the received A commit as its only parent')
    }
    return receipt('continue', value, 'b', evidenceEligible, context.rootTransfer, {
      sawBaseCommit: base.commitDigest,
      parentCommitIds: observed.parentCommitIds,
      revisionId: sequentialRevision,
      snapshotDigest: observed.snapshotDigest,
      commitDigest: observed.commitDigest,
      writeStatus: published.writeStatus,
    })
  })
}

async function acknowledgeContinuation(workspaceRoot: string, value: Fixture, timeoutSeconds: number, evidenceEligible: boolean) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const baseRevision = revisionId(value, 'base')
    const sequentialRevision = revisionId(value, 'sequential-b')
    const base = await waitForRevision(context, value, baseRevision, timeoutSeconds)
    const continuation = await waitForRevision(context, value, sequentialRevision, timeoutSeconds)
    if (continuation.parentCommitIds.length !== 1 || continuation.parentCommitIds[0] !== base.commitDigest) {
      throw new Error('received B continuation does not name the original A commit as its only parent')
    }
    if (continuation.snapshotDigest !== contentDigest(contentFor(value, 'sequential-b'))) {
      throw new Error('received B continuation bytes do not match the declared digest')
    }
    return receipt('ack', value, 'a', evidenceEligible, context.rootTransfer, {
      sawBaseCommit: base.commitDigest,
      sawContinuationCommit: continuation.commitDigest,
      parentCommitIds: continuation.parentCommitIds,
      revisionId: sequentialRevision,
      snapshotDigest: continuation.snapshotDigest,
    })
  })
}

async function fork(workspaceRoot: string, value: Fixture, branch: Branch, timeoutSeconds: number, evidenceEligible: boolean) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const commonRevision = revisionId(value, 'sequential-b')
    const common = await waitForRevision(context, value, commonRevision, timeoutSeconds)
    const ownRevision = revisionId(value, branch === 'a' ? 'fork-a' : 'fork-b')
    const published = await publishRevision(
      context,
      value,
      branch,
      branch === 'a' ? 'fork-a' : 'fork-b',
      ownRevision,
      [commonRevision],
      [common.commitDigest],
    )
    const observed = await waitForRevision(context, value, ownRevision, timeoutSeconds)
    if (observed.parentCommitIds.length !== 1 || observed.parentCommitIds[0] !== common.commitDigest) {
      throw new Error('offline fork does not use the common continuation commit as its only parent')
    }
    return receipt('fork', value, branch, evidenceEligible, context.rootTransfer, {
      commonCommitDigest: common.commitDigest,
      revisionId: ownRevision,
      snapshotDigest: observed.snapshotDigest,
      commitDigest: observed.commitDigest,
      writeStatus: published.writeStatus,
    })
  })
}

async function verifyFork(workspaceRoot: string, value: Fixture, timeoutSeconds: number, evidenceEligible: boolean) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const commonRevision = revisionId(value, 'sequential-b')
    const forkA = revisionId(value, 'fork-a')
    const forkB = revisionId(value, 'fork-b')
    const common = await waitForRevision(context, value, commonRevision, timeoutSeconds)
    const observedA = await waitFor(`fork A revision ${forkA}`, timeoutSeconds, async () => {
      const projection = await readProjection(context)
      return projection === undefined ? undefined : readyRevision(projection, value, forkA)
    })
    const observedB = await waitFor(`fork B revision ${forkB}`, timeoutSeconds, async () => {
      const projection = await readProjection(context)
      return projection === undefined ? undefined : readyRevision(projection, value, forkB)
    })
    for (const branch of [observedA, observedB]) {
      if (branch.parentCommitIds.length !== 1 || branch.parentCommitIds[0] !== common.commitDigest) {
        throw new Error('a retained branch does not descend only from the common commit')
      }
    }
    const projection = await readProjection(context)
    if (projection === undefined) throw new Error('projection disappeared after both branches arrived')
    const resource = assertForkHeads(projection, value)
    return receipt('verify-fork', value, 'a', evidenceEligible, context.rootTransfer, {
      commonCommitDigest: common.commitDigest,
      branches: [
        { revisionId: forkA, commitDigest: observedA.commitDigest, snapshotDigest: observedA.snapshotDigest },
        { revisionId: forkB, commitDigest: observedB.commitDigest, snapshotDigest: observedB.snapshotDigest },
      ],
      requiresResolution: resource.requiresResolution,
    })
  })
}

async function decide(workspaceRoot: string, value: Fixture, selected: Branch, timeoutSeconds: number, evidenceEligible: boolean) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const forkA = revisionId(value, 'fork-a')
    const forkB = revisionId(value, 'fork-b')
    await waitForRevision(context, value, forkA, timeoutSeconds)
    await waitForRevision(context, value, forkB, timeoutSeconds)
    const projection = await readProjection(context)
    if (projection === undefined) throw new Error('projection disappeared before recording the decision')
    assertForkHeads(projection, value)
    const decision = decisionRecord(value, selected)
    const digest = canonicalDigest(decision)
    const written = await context.pkg.putRecord(decision)
    if (written.digest !== digest) throw new Error('written decision digest changed during canonicalization')
    return receipt('decide', value, 'a', evidenceEligible, context.rootTransfer, {
      decisionId: selected === 'a' ? value.decisionA : value.decisionB,
      decision: 'select',
      selectedRevisionId: selected === 'a' ? forkA : forkB,
      rejectedRevisionId: selected === 'a' ? forkB : forkA,
      decisionDigest: digest,
      writeStatus: written.status,
    })
  })
}

async function verifyDecision(
  workspaceRoot: string,
  value: Fixture,
  selected: Branch,
  timeoutSeconds: number,
  evidenceEligible: boolean,
) {
  return await withPackage(workspaceRoot, value, evidenceEligible, async (context) => {
    const expected = decisionRecord(value, selected)
    const digest = canonicalDigest(expected)
    const decisionId = selected === 'a' ? value.decisionA : value.decisionB
    const observed = await waitFor(`decision ${decisionId}`, timeoutSeconds, async () => {
      const projection = await readProjection(context)
      if (projection === undefined) return undefined
      const record = projection.decisions.find(item => item.recordId === digest)
      if (record?.status !== 'ready') return undefined
      if (!projection.decisionHeads.includes(decisionId)) return undefined
      return { record, projection }
    })
    const expectedSelected = revisionId(value, selected === 'a' ? 'fork-a' : 'fork-b')
    const expectedRejected = revisionId(value, selected === 'a' ? 'fork-b' : 'fork-a')
    if (observed.record.selectedRevisionIds.length !== 1
      || observed.record.selectedRevisionIds[0] !== expectedSelected
      || observed.record.rejectedRevisionIds.length !== 1
      || observed.record.rejectedRevisionIds[0] !== expectedRejected) {
      throw new Error('received decision does not select and reject the expected branch revisions')
    }
    if (observed.projection.decisionHeads.length !== 1) {
      throw new Error('acceptance run contains an unexpected additional decision head')
    }
    assertForkHeads(observed.projection, value)
    return receipt('verify-decision', value, 'b', evidenceEligible, context.rootTransfer, {
      decisionId,
      decisionDigest: digest,
      selectedRevisionId: expectedSelected,
      rejectedRevisionId: expectedRejected,
      decisionHeads: observed.projection.decisionHeads,
    })
  })
}

function option(args: readonly string[], name: string): string {
  const index = args.indexOf(name)
  const value = index < 0 ? undefined : args[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`missing required option ${name}`)
  return value
}

function timeoutSeconds(args: readonly string[]): number {
  const index = args.indexOf('--timeout-seconds')
  if (index < 0) return 300
  const raw = args[index + 1]
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1800) {
    throw new Error('--timeout-seconds must be an integer from 1 to 1800')
  }
  return parsed
}

async function dryRun() {
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-patent-icloud-acceptance-dry-'))
  try {
    const runId = `dryrun-${hex32('run', new Date().toISOString(), String(process.pid)).slice(0, 12)}`
    const value = fixture(runId)
    const root = join(temporary, 'workspace')
    const steps = []
    async function checkedStep<T>(name: string, action: () => Promise<T>): Promise<T> {
      try {
        return await action()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`${name}: ${message}`)
      }
    }
    steps.push(await checkedStep('seed', () => seed(root, value, 10, false)))
    steps.push(await checkedStep('continue', () => continueFromBase(root, value, 10, false)))
    steps.push(await checkedStep('ack', () => acknowledgeContinuation(root, value, 10, false)))
    steps.push(await checkedStep('fork A', () => fork(root, value, 'a', 10, false)))
    steps.push(await checkedStep('fork B', () => fork(root, value, 'b', 10, false)))
    steps.push(await checkedStep('verify fork', () => verifyFork(root, value, 10, false)))
    steps.push(await checkedStep('decide', () => decide(root, value, 'a', 10, false)))
    steps.push(await checkedStep('verify decision', () => verifyDecision(root, value, 'a', 10, false)))
    return {
      probe: 'dsh-patent-icloud-acceptance/v1',
      dryRun: true,
      passed: true,
      acceptanceEvidence: false,
      note: 'Single-machine self-test only. It cannot satisfy G3 or enable managed-synced.',
      steps: steps.map(item => item.step),
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'dry-run') {
    console.log(JSON.stringify(await dryRun(), null, 2))
    return
  }
  if (command === undefined) throw new Error('expected seed, continue, ack, fork, verify-fork, decide, verify-decision, or dry-run')
  const root = option(args, '--root')
  const value = fixture(option(args, '--run'))
  const timeout = timeoutSeconds(args)
  if (command === 'seed') console.log(JSON.stringify(await seed(root, value, timeout, true), null, 2))
  else if (command === 'continue') console.log(JSON.stringify(await continueFromBase(root, value, timeout, true), null, 2))
  else if (command === 'ack') console.log(JSON.stringify(await acknowledgeContinuation(root, value, timeout, true), null, 2))
  else if (command === 'fork') {
    const branch = option(args, '--branch')
    if (branch !== 'a' && branch !== 'b') throw new Error('--branch must be a or b')
    console.log(JSON.stringify(await fork(root, value, branch, timeout, true), null, 2))
  } else if (command === 'verify-fork') console.log(JSON.stringify(await verifyFork(root, value, timeout, true), null, 2))
  else if (command === 'decide') {
    const selected = option(args, '--select')
    if (selected !== 'a' && selected !== 'b') throw new Error('--select must be a or b')
    console.log(JSON.stringify(await decide(root, value, selected, timeout, true), null, 2))
  } else if (command === 'verify-decision') {
    const selected = option(args, '--select')
    if (selected !== 'a' && selected !== 'b') throw new Error('--select must be a or b')
    console.log(JSON.stringify(await verifyDecision(root, value, selected, timeout, true), null, 2))
  } else {
    throw new Error(`unknown command: ${command}`)
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(JSON.stringify({ probe: 'dsh-patent-icloud-acceptance/v1', passed: false, error: message }, null, 2))
  process.exitCode = 1
})
