import { mkdir, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalDigest, contentDigest } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import type { CasePackageSnapshot } from './local-case-store.ts'
import type {
  CandidateId,
  CandidateProjection,
  CommitProjection,
  ContentProjection,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  ProjectId,
  ResourceHead,
  ResourceId,
  RevisionId,
} from './types.ts'

const CATALOG_SCHEMA_VERSION = 2

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS case_snapshots (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    source_digest  TEXT NOT NULL,
    refreshed_at   TEXT NOT NULL,
    record_count   INTEGER NOT NULL CHECK (record_count >= 0),
    decision_count INTEGER NOT NULL CHECK (decision_count >= 0),
    PRIMARY KEY (workspace_root, matter_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_capabilities (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    capability     TEXT NOT NULL,
    PRIMARY KEY (workspace_root, matter_id, capability)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_resources (
    workspace_root    TEXT NOT NULL,
    matter_id         TEXT NOT NULL,
    resource_id       TEXT NOT NULL,
    domain_type       TEXT NOT NULL,
    scope             TEXT NOT NULL CHECK (scope IN ('shared', 'project')),
    project_id        TEXT,
    requires_resolution INTEGER NOT NULL CHECK (requires_resolution IN (0, 1)),
    PRIMARY KEY (workspace_root, matter_id, resource_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_resource_heads (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    resource_id    TEXT NOT NULL,
    revision_id    TEXT NOT NULL,
    snapshot_digest TEXT NOT NULL,
    content_status TEXT NOT NULL CHECK (content_status IN ('available', 'waiting', 'corrupt', 'cleared')),
    PRIMARY KEY (workspace_root, matter_id, resource_id, revision_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_commits (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    record_id      TEXT NOT NULL,
    status         TEXT NOT NULL CHECK (status IN ('ready', 'waiting', 'blocked', 'invalid', 'unsupported')),
    PRIMARY KEY (workspace_root, matter_id, record_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_candidates (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    record_id      TEXT NOT NULL,
    candidate_id   TEXT NOT NULL,
    operation_id   TEXT NOT NULL,
    availability   TEXT NOT NULL CHECK (availability IN ('ready', 'stale', 'waiting', 'blocked', 'invalid', 'unsupported')),
    acceptance     TEXT NOT NULL CHECK (acceptance IN ('undecided', 'accepted', 'rejected', 'conflict')),
    PRIMARY KEY (workspace_root, matter_id, record_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_contents (
    workspace_root TEXT NOT NULL,
    matter_id      TEXT NOT NULL,
    digest         TEXT NOT NULL,
    status         TEXT NOT NULL CHECK (status IN ('available', 'waiting', 'corrupt', 'cleared')),
    PRIMARY KEY (workspace_root, matter_id, digest)
  ) STRICT;
`

const DROP_SCHEMA_SQL = `
  DROP TABLE IF EXISTS case_resource_heads;
  DROP TABLE IF EXISTS case_resources;
  DROP TABLE IF EXISTS case_commits;
  DROP TABLE IF EXISTS case_candidates;
  DROP TABLE IF EXISTS case_contents;
  DROP TABLE IF EXISTS case_capabilities;
  DROP TABLE IF EXISTS case_snapshots;
`

const INDEXED_TABLES = [
  'case_resource_heads',
  'case_resources',
  'case_commits',
  'case_candidates',
  'case_contents',
  'case_capabilities',
  'case_snapshots',
] as const

/** One resource entry returned by the derived SQLite catalog. */
export interface CaseIndexResource {
  readonly resourceId: ResourceId
  readonly domainType: string
  readonly scope: 'shared' | 'project'
  readonly projectId: ProjectId | null
  readonly requiresResolution: boolean
  readonly heads: readonly ResourceHead[]
}

/** Rebuildable, query-oriented projection cached in `catalog.sqlite`. */
export interface CaseIndexSnapshot {
  readonly workspaceRoot: string
  readonly matterId: MatterId
  readonly sourceDigest: Digest
  readonly refreshedAt: string
  readonly capabilities: readonly string[]
  readonly counts: {
    readonly records: number
    readonly contents: number
    readonly commits: number
    readonly resources: number
    readonly candidates: number
    readonly decisions: number
  }
  readonly resources: readonly CaseIndexResource[]
  readonly commits: readonly Pick<CommitProjection, 'recordId' | 'status'>[]
  readonly candidates: readonly Pick<CandidateProjection,
    'recordId' | 'candidateId' | 'operationId' | 'availability' | 'acceptance'>[]
  readonly contents: readonly ContentProjection[]
}

interface SnapshotRow {
  readonly workspace_root: string
  readonly matter_id: MatterId
  readonly source_digest: Digest
  readonly refreshed_at: string
  readonly record_count: number
  readonly decision_count: number
}

interface ResourceRow {
  readonly resource_id: ResourceId
  readonly domain_type: string
  readonly scope: 'shared' | 'project'
  readonly project_id: ProjectId | null
  readonly requires_resolution: number
}

interface HeadRow {
  readonly resource_id: ResourceId
  readonly revision_id: RevisionId
  readonly snapshot_digest: Digest
  readonly content_status: ContentProjection['status']
}

interface CommitRow {
  readonly record_id: Digest
  readonly status: CommitProjection['status']
}

interface CandidateRow {
  readonly record_id: Digest
  readonly candidate_id: CandidateId
  readonly operation_id: OperationId
  readonly availability: CandidateProjection['availability']
  readonly acceptance: CandidateProjection['acceptance']
}

interface ContentRow {
  readonly digest: Digest
  readonly status: ContentProjection['status']
}

interface CapabilityRow {
  readonly capability: string
}

function brandedId<T extends Branded<string>>(prefix: string): z.ZodType<T> {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`)).transform(value => value as T)
}

const digestSchema: z.ZodType<Digest> = z.string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .transform(value => value as Digest)
const matterIdSchema = brandedId<MatterId>('matter')
const projectIdSchema = brandedId<ProjectId>('project')
const resourceIdSchema = brandedId<ResourceId>('resource')
const revisionIdSchema = brandedId<RevisionId>('revision')
const candidateIdSchema = brandedId<CandidateId>('candidate')
const operationIdSchema = brandedId<OperationId>('operation')
const timestampSchema = z.iso.datetime({ precision: 3 })
const contentStatusSchema = z.enum(['available', 'waiting', 'corrupt', 'cleared'])
const commitStatusSchema = z.enum(['ready', 'waiting', 'blocked', 'invalid', 'unsupported'])

const snapshotRowSchema: z.ZodType<SnapshotRow> = z.object({
  workspace_root: z.string().min(1),
  matter_id: matterIdSchema,
  source_digest: digestSchema,
  refreshed_at: timestampSchema,
  record_count: z.number().int().min(0),
  decision_count: z.number().int().min(0),
}).strict()

const resourceRowSchema: z.ZodType<ResourceRow> = z.object({
  resource_id: resourceIdSchema,
  domain_type: z.string().min(1),
  scope: z.enum(['shared', 'project']),
  project_id: projectIdSchema.nullable(),
  requires_resolution: z.union([z.literal(0), z.literal(1)]),
}).strict()

const headRowSchema: z.ZodType<HeadRow> = z.object({
  resource_id: resourceIdSchema,
  revision_id: revisionIdSchema,
  snapshot_digest: digestSchema,
  content_status: contentStatusSchema,
}).strict()

const commitRowSchema: z.ZodType<CommitRow> = z.object({
  record_id: digestSchema,
  status: commitStatusSchema,
}).strict()

const candidateRowSchema: z.ZodType<CandidateRow> = z.object({
  record_id: digestSchema,
  candidate_id: candidateIdSchema,
  operation_id: operationIdSchema,
  availability: z.enum(['ready', 'stale', 'waiting', 'blocked', 'invalid', 'unsupported']),
  acceptance: z.enum(['undecided', 'accepted', 'rejected', 'conflict']),
}).strict()

const contentRowSchema: z.ZodType<ContentRow> = z.object({
  digest: digestSchema,
  status: contentStatusSchema,
}).strict()

const capabilityRowSchema: z.ZodType<CapabilityRow> = z.object({
  capability: z.string().min(1),
}).strict()

/**
 * Canonicalize a capability set for shared index storage and matching.
 * @param capabilities - Capability names understood by one host.
 * @returns Sorted duplicate-free capability names.
 */
export function normalizeCaseCapabilities(capabilities: readonly string[] = []): readonly string[] {
  return [...new Set(capabilities)].sort()
}

function sameCapabilities(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function readDatabaseVersion(db: DatabaseSync): number {
  return z.object({ user_version: z.number().int() }).parse(db.prepare('PRAGMA user_version').get()).user_version
}

function parseRows<T>(schema: z.ZodType<readonly T[]>, values: unknown): readonly T[] {
  const parsed = schema.safeParse(values)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '本机派生索引数据损坏，必须从案件包重建', {
      cause: parsed.error,
    })
  }
  return parsed.data
}

/**
 * Hash every exact file observation that contributed to a package projection.
 * @param snapshot - Immutable package files scanned from one matter.
 * @returns Stable digest of record text, claimed content bytes, and unexpected entries.
 */
export function casePackageSourceDigest(snapshot: CasePackageSnapshot): Digest {
  const encoder = new TextEncoder()
  const records = snapshot.records.map(entry => ({
    id: entry.id,
    digest: contentDigest(encoder.encode(entry.text)),
  })).sort((left, right) => `${left.id}\u0000${left.digest}`.localeCompare(`${right.id}\u0000${right.digest}`))
  const contents = snapshot.contents.map(entry => ({
    claimed: entry.digest,
    actual: contentDigest(entry.bytes),
  })).sort((left, right) =>
    `${left.claimed}\u0000${left.actual}`.localeCompare(`${right.claimed}\u0000${right.actual}`))
  return canonicalDigest({
    records,
    contents,
    unexpectedEntries: [...snapshot.unexpectedEntries].sort(),
  })
}

/**
 * Device-local SQLite cache derived exclusively from immutable case packages.
 */
export class LocalCaseCatalog {
  private readonly databasePath: string

  /**
   * @param deviceRoot - Shared application-private device root containing `catalog.sqlite`.
   */
  constructor(deviceRoot: string) {
    this.databasePath = join(resolve(deviceRoot), 'catalog.sqlite')
  }

  /**
   * Replace every cached row for one case with a freshly scanned projection.
   * @param workspaceRoot - Anchored workspace whose package was scanned.
   * @param matterId - Matter represented by the projection.
   * @param sourceDigest - Digest of the exact files that produced the projection.
   * @param refreshedAt - UTC time when this scan completed.
   * @param capabilities - Capability names supported by the host that derived the projection.
   * @param projection - Authoritative projection derived from the package.
   * @returns The cached snapshot written to SQLite.
   */
  async replace(
    workspaceRoot: string,
    matterId: MatterId,
    sourceDigest: Digest,
    refreshedAt: string,
    capabilities: readonly string[],
    projection: PatentCaseProjection,
  ): Promise<CaseIndexSnapshot> {
    const normalizedCapabilities = normalizeCaseCapabilities(capabilities)
    const resourceRows: ResourceRow[] = projection.resources.map(resource => ({
      resource_id: resource.resourceId,
      domain_type: resource.domainType,
      scope: resource.scope,
      project_id: resource.projectId ?? null,
      requires_resolution: Number(resource.requiresResolution),
    }))
    const headRows: HeadRow[] = projection.resources.flatMap(resource => resource.heads.map(head => ({
      resource_id: resource.resourceId,
      revision_id: head.revisionId,
      snapshot_digest: head.snapshotDigest,
      content_status: head.status,
    })))
    return this.withWriteDatabase((db) => {
      db.exec('BEGIN IMMEDIATE')
      for (const table of INDEXED_TABLES) {
        db.prepare(`DELETE FROM ${table} WHERE workspace_root = ? AND matter_id = ?`).run(workspaceRoot, matterId)
      }
      db.prepare(`
        INSERT INTO case_snapshots
          (workspace_root, matter_id, source_digest, refreshed_at, record_count, decision_count)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(workspaceRoot, matterId, sourceDigest, refreshedAt, projection.records.length, projection.decisions.length)
      const insertCapability = db.prepare(`
        INSERT INTO case_capabilities (workspace_root, matter_id, capability)
        VALUES (?, ?, ?)
      `)
      for (const capability of normalizedCapabilities) {
        insertCapability.run(workspaceRoot, matterId, capability)
      }
      const insertResource = db.prepare(`
        INSERT INTO case_resources
          (workspace_root, matter_id, resource_id, domain_type, scope, project_id, requires_resolution)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const row of resourceRows) {
        insertResource.run(
          workspaceRoot,
          matterId,
          row.resource_id,
          row.domain_type,
          row.scope,
          row.project_id,
          row.requires_resolution,
        )
      }
      const insertHead = db.prepare(`
        INSERT INTO case_resource_heads
          (workspace_root, matter_id, resource_id, revision_id, snapshot_digest, content_status)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      for (const row of headRows) {
        insertHead.run(
          workspaceRoot,
          matterId,
          row.resource_id,
          row.revision_id,
          row.snapshot_digest,
          row.content_status,
        )
      }
      const insertCommit = db.prepare(`
        INSERT INTO case_commits (workspace_root, matter_id, record_id, status)
        VALUES (?, ?, ?, ?)
      `)
      for (const commit of projection.commits) {
        insertCommit.run(workspaceRoot, matterId, commit.recordId, commit.status)
      }
      const insertCandidate = db.prepare(`
        INSERT INTO case_candidates
          (workspace_root, matter_id, record_id, candidate_id, operation_id, availability, acceptance)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const candidate of projection.candidates) {
        insertCandidate.run(
          workspaceRoot,
          matterId,
          candidate.recordId,
          candidate.candidateId,
          candidate.operationId,
          candidate.availability,
          candidate.acceptance,
        )
      }
      const insertContent = db.prepare(`
        INSERT INTO case_contents (workspace_root, matter_id, digest, status)
        VALUES (?, ?, ?, ?)
      `)
      for (const content of projection.contents) {
        insertContent.run(workspaceRoot, matterId, content.digest, content.status)
      }
      db.exec('COMMIT')
      return {
        workspaceRoot,
        matterId,
        sourceDigest,
        refreshedAt,
        capabilities: normalizedCapabilities,
        counts: {
          records: projection.records.length,
          contents: projection.contents.length,
          commits: projection.commits.length,
          resources: projection.resources.length,
          candidates: projection.candidates.length,
          decisions: projection.decisions.length,
        },
        resources: projection.resources.map(resource => ({
          resourceId: resource.resourceId,
          domainType: resource.domainType,
          scope: resource.scope,
          projectId: resource.projectId ?? null,
          requiresResolution: resource.requiresResolution,
          heads: resource.heads,
        })),
        commits: projection.commits.map(commit => ({ recordId: commit.recordId, status: commit.status })),
        candidates: projection.candidates.map(candidate => ({
          recordId: candidate.recordId,
          candidateId: candidate.candidateId,
          operationId: candidate.operationId,
          availability: candidate.availability,
          acceptance: candidate.acceptance,
        })),
        contents: projection.contents,
      }
    })
  }

  /**
   * Read the derived snapshot for one workspace and matter.
   * @param workspaceRoot - Anchored workspace used for the last rebuild.
   * @param matterId - Matter whose derived rows are requested.
   * @param capabilities - Capability names requested by the reader.
   * @returns Cached snapshot, or `undefined` when the catalog has no row for that package.
   */
  async read(
    workspaceRoot: string,
    matterId: MatterId,
    capabilities: readonly string[] = [],
  ): Promise<CaseIndexSnapshot | undefined> {
    const requestedCapabilities = normalizeCaseCapabilities(capabilities)
    return this.withReadDatabase((db) => {
      db.exec('BEGIN')
      const snapshotValue = db.prepare(`
        SELECT workspace_root, matter_id, source_digest, refreshed_at, record_count, decision_count
        FROM case_snapshots WHERE workspace_root = ? AND matter_id = ?
      `).get(workspaceRoot, matterId)
      if (snapshotValue === undefined) {
        db.exec('COMMIT')
        return undefined
      }
      const snapshotRows = parseRows(z.array(snapshotRowSchema), [snapshotValue])
      const snapshot = snapshotRows[0] as SnapshotRow
      const capabilityRows = parseRows(z.array(capabilityRowSchema), db.prepare(`
        SELECT capability FROM case_capabilities
        WHERE workspace_root = ? AND matter_id = ? ORDER BY capability
      `).all(workspaceRoot, matterId))
      const storedCapabilities = capabilityRows.map(row => row.capability)
      if (!sameCapabilities(storedCapabilities, requestedCapabilities)) {
        db.exec('COMMIT')
        return undefined
      }
      const resourceRows = parseRows(z.array(resourceRowSchema), db.prepare(`
        SELECT resource_id, domain_type, scope, project_id, requires_resolution
        FROM case_resources WHERE workspace_root = ? AND matter_id = ? ORDER BY resource_id
      `).all(workspaceRoot, matterId))
      const headRows = parseRows(z.array(headRowSchema), db.prepare(`
        SELECT resource_id, revision_id, snapshot_digest, content_status
        FROM case_resource_heads WHERE workspace_root = ? AND matter_id = ?
        ORDER BY resource_id, revision_id
      `).all(workspaceRoot, matterId))
      const commitRows = parseRows(z.array(commitRowSchema), db.prepare(`
        SELECT record_id, status FROM case_commits
        WHERE workspace_root = ? AND matter_id = ? ORDER BY record_id
      `).all(workspaceRoot, matterId))
      const candidateRows = parseRows(z.array(candidateRowSchema), db.prepare(`
        SELECT record_id, candidate_id, operation_id, availability, acceptance
        FROM case_candidates WHERE workspace_root = ? AND matter_id = ? ORDER BY record_id
      `).all(workspaceRoot, matterId))
      const contentRows = parseRows(z.array(contentRowSchema), db.prepare(`
        SELECT digest, status FROM case_contents
        WHERE workspace_root = ? AND matter_id = ? ORDER BY digest
      `).all(workspaceRoot, matterId))
      const headsByResource = new Map<ResourceId, ResourceHead[]>(
        resourceRows.map(row => [row.resource_id, []]),
      )
      for (const row of headRows) {
        (headsByResource.get(row.resource_id) as ResourceHead[]).push({
          revisionId: row.revision_id,
          snapshotDigest: row.snapshot_digest,
          status: row.content_status,
        })
      }
      const result: CaseIndexSnapshot = {
        workspaceRoot: snapshot.workspace_root,
        matterId: snapshot.matter_id,
        sourceDigest: snapshot.source_digest,
        refreshedAt: snapshot.refreshed_at,
        capabilities: storedCapabilities,
        counts: {
          records: snapshot.record_count,
          contents: contentRows.length,
          commits: commitRows.length,
          resources: resourceRows.length,
          candidates: candidateRows.length,
          decisions: snapshot.decision_count,
        },
        resources: resourceRows.map(resource => ({
          resourceId: resource.resource_id,
          domainType: resource.domain_type,
          scope: resource.scope,
          projectId: resource.project_id,
          requiresResolution: Boolean(resource.requires_resolution),
          heads: headsByResource.get(resource.resource_id) as ResourceHead[],
        })),
        commits: commitRows.map(row => ({ recordId: row.record_id, status: row.status })),
        candidates: candidateRows.map(row => ({
          recordId: row.record_id,
          candidateId: row.candidate_id,
          operationId: row.operation_id,
          availability: row.availability,
          acceptance: row.acceptance,
        })),
        contents: contentRows,
      }
      db.exec('COMMIT')
      return result
    })
  }

  private async withReadDatabase<T>(operation: (db: DatabaseSync) => T): Promise<T | undefined> {
    let db: DatabaseSync | undefined
    try {
      try {
        const handle = await open(this.databasePath, 'r')
        await handle.close()
      } catch (error) {
        if (isENOENT(error)) return undefined
        throw error
      }
      db = new DatabaseSync(this.databasePath, { readOnly: true, timeout: 5_000 })
      const version = readDatabaseVersion(db)
      if (version < CATALOG_SCHEMA_VERSION) return undefined
      if (version !== CATALOG_SCHEMA_VERSION) {
        throw new PatentCaseProtocolError(
          'FORMAT_UNSUPPORTED',
          `catalog.sqlite 的模式版本 ${version} 与当前版本 ${CATALOG_SCHEMA_VERSION} 不兼容`,
        )
      }
      db.exec('PRAGMA foreign_keys = ON')
      return operation(db)
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '无法读写本机案件派生索引 catalog.sqlite', { cause: error })
    } finally {
      db?.close()
    }
  }

  private async withWriteDatabase<T>(operation: (db: DatabaseSync) => T): Promise<T> {
    let db: DatabaseSync | undefined
    try {
      await mkdir(dirname(this.databasePath), { recursive: true, mode: 0o700 })
      const handle = await open(this.databasePath, 'a', 0o600)
      await handle.close()
      db = new DatabaseSync(this.databasePath, { timeout: 5_000 })
      const version = readDatabaseVersion(db)
      if (version !== CATALOG_SCHEMA_VERSION && version !== 0 && version !== 1) {
        throw new PatentCaseProtocolError(
          'FORMAT_UNSUPPORTED',
          `catalog.sqlite 的模式版本 ${version} 与当前版本 ${CATALOG_SCHEMA_VERSION} 不兼容`,
        )
      }
      db.exec('PRAGMA foreign_keys = ON')
      db.exec('PRAGMA synchronous = FULL')
      if (version !== CATALOG_SCHEMA_VERSION) this.initializeSchema(db, version)
      return operation(db)
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '无法读写本机案件派生索引 catalog.sqlite', { cause: error })
    } finally {
      db?.close()
    }
  }

  private initializeSchema(db: DatabaseSync, version: 0 | 1): void {
    db.exec('PRAGMA journal_mode = DELETE')
    db.exec('BEGIN IMMEDIATE')
    if (version === 1) db.exec(DROP_SCHEMA_SQL)
    db.exec(SCHEMA_SQL)
    db.exec(`PRAGMA user_version = ${CATALOG_SCHEMA_VERSION}`)
    db.exec('COMMIT')
  }
}
