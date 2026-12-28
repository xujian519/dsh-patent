/**
 * File-backed graph checkpoint store: one JSON file per checkpoint id, reusing
 * {@link JsonFileStore} for atomic writes. Current records require
 * `schemaVersion: 2` and live under `v2/`; unversioned legacy records remain
 * readable from the top-level directory without being moved or overwritten.
 */

import { basename, join } from 'node:path'
import {
  GRAPH_CHECKPOINT_SCHEMA_VERSION,
  sortGraphCheckpointsForResume,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyStringArray,
  isNonNegativeInteger,
  readNonEmptyString,
  type CheckpointStore,
  type GraphCheckpoint,
} from '@deepseek-ai/dsh-patent-core'
import { JsonFileStore, StoredRecordError, parseStoredJsonRecord } from './persist-utils.ts'

/** Record kind name that enters StoredRecordError messages. */
const CHECKPOINT_RECORD_KIND = 'checkpoint'

/**
 * Parse and validate one persisted checkpoint record.
 * @param raw - File text.
 * @param file - Record file path.
 * @param legacy - Whether the record came from the unversioned top-level namespace.
 * @returns The validated checkpoint normalized to the current protocol.
 * @throws StoredRecordError when the record does not satisfy the selected format.
 */
function parseGraphCheckpoint(raw: string, file: string, legacy: boolean): GraphCheckpoint {
  const record = parseStoredJsonRecord(raw, file, CHECKPOINT_RECORD_KIND)
  const invalid = (detail: string): StoredRecordError =>
    new StoredRecordError(file, CHECKPOINT_RECORD_KIND, detail)
  if (legacy && record['schemaVersion'] !== undefined) {
    throw invalid('schemaVersion is not allowed in the legacy checkpoint namespace')
  }
  const allowed = legacy
    ? ['id', 'graphId', 'stepIndex', 'state', 'activeNodes', 'createdAt']
    : ['schemaVersion', 'id', 'graphId', 'stepIndex', 'state', 'activeNodes', 'createdAt', 'runInstanceId', 'runCreatedAt']
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw invalid(`unknown field ${JSON.stringify(key)}`)
  }
  if (!legacy && record['schemaVersion'] !== GRAPH_CHECKPOINT_SCHEMA_VERSION) {
    throw invalid(`schemaVersion must be ${String(GRAPH_CHECKPOINT_SCHEMA_VERSION)}`)
  }
  const id = readNonEmptyString(record, 'id')
  if (id === undefined) throw invalid('id must be a non-empty string')
  const graphId = readNonEmptyString(record, 'graphId')
  if (graphId === undefined) throw invalid('graphId must be a non-empty string')
  const stepIndex = record['stepIndex']
  if (!isNonNegativeInteger(stepIndex)) throw invalid('stepIndex must be a non-negative integer')
  const state = record['state']
  if (!isJsonRecord(state)) throw invalid('state must be a JSON object')
  const activeNodes = record['activeNodes']
  if (!isNonEmptyStringArray(activeNodes)) throw invalid('activeNodes must be an array of non-empty strings')
  const createdAt = record['createdAt']
  if (!isFiniteNumber(createdAt)) throw invalid('createdAt must be a finite number')
  const runInstanceId = record['runInstanceId']
  if (runInstanceId !== undefined && (typeof runInstanceId !== 'string' || runInstanceId.length === 0)) {
    throw invalid('runInstanceId must be a non-empty string')
  }
  const runCreatedAt = record['runCreatedAt']
  if (runCreatedAt !== undefined && !isFiniteNumber(runCreatedAt)) {
    throw invalid('runCreatedAt must be a finite number')
  }
  const fileId = basename(file, '.json')
  if (id !== fileId) throw invalid(`id ${JSON.stringify(id)} does not match file name ${JSON.stringify(fileId)}`)
  return {
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id,
    graphId,
    stepIndex,
    state,
    activeNodes,
    createdAt,
    ...(runInstanceId === undefined ? {} : { runInstanceId }),
    ...(runCreatedAt === undefined ? {} : { runCreatedAt }),
  }
}

/**
 * Per-id JSON file checkpoint store. Current writes go to `v2/`; legacy files
 * at the top level are read-only inputs and stay intact after a later save.
 */
export class JsonFileCheckpointStore implements CheckpointStore {
  private readonly current: JsonFileStore<GraphCheckpoint>
  private readonly legacy: JsonFileStore<GraphCheckpoint>

  constructor(dir: string) {
    this.current = new JsonFileStore<GraphCheckpoint>(
      join(dir, 'v2'),
      (raw, file) => parseGraphCheckpoint(raw, file, false),
      'checkpointId',
    )
    this.legacy = new JsonFileStore<GraphCheckpoint>(
      dir,
      (raw, file) => parseGraphCheckpoint(raw, file, true),
      'checkpointId',
    )
  }

  async save(checkpoint: GraphCheckpoint): Promise<void> {
    await this.current.save(checkpoint.id, checkpoint)
  }

  async load(id: string): Promise<GraphCheckpoint | undefined> {
    return await this.current.load(id) ?? await this.legacy.load(id)
  }

  async loadLatest(graphId: string): Promise<GraphCheckpoint | undefined> {
    const ids = await this.list(graphId)
    const last = ids.at(-1)
    if (last === undefined) return undefined
    return this.load(last)
  }

  async list(graphId: string): Promise<string[]> {
    const ids = [...new Set([
      ...await this.current.listIds(),
      ...await this.legacy.listIds(),
    ])]
    const matches: GraphCheckpoint[] = []
    for (const id of ids) {
      const cp = await this.load(id)
      if (cp?.graphId === graphId) matches.push(cp)
    }
    return sortGraphCheckpointsForResume(matches).map(cp => cp.id)
  }
}
