/**
 * File-backed graph checkpoint store: one JSON file per checkpoint id, reusing
 * {@link JsonFileStore} for atomic writes. Records are validated field by field
 * and their `id` must match the file name; a non-conforming record raises
 * {@link StoredRecordError} instead of being returned as a checkpoint.
 */

import { basename } from 'node:path'
import {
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
 * @returns The validated checkpoint.
 * @throws StoredRecordError when the record does not satisfy the GraphCheckpoint contract.
 */
function parseGraphCheckpoint(raw: string, file: string): GraphCheckpoint {
  const record = parseStoredJsonRecord(raw, file, CHECKPOINT_RECORD_KIND)
  const invalid = (detail: string): StoredRecordError =>
    new StoredRecordError(file, CHECKPOINT_RECORD_KIND, detail)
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
  const fileId = basename(file, '.json')
  if (id !== fileId) throw invalid(`id ${JSON.stringify(id)} does not match file name ${JSON.stringify(fileId)}`)
  return { id, graphId, stepIndex, state, activeNodes, createdAt }
}

/**
 * 每 id 一个 JSON 文件的检查点存储（复用 JsonFileStore 原子写）。
 *
 * 读取时逐字段校验并核对 `id` 与文件名；不满足契约的记录抛
 * {@link StoredRecordError}，不会作为有效检查点返回。
 */
export class JsonFileCheckpointStore implements CheckpointStore {
  private readonly store: JsonFileStore<GraphCheckpoint>

  constructor(dir: string) {
    this.store = new JsonFileStore<GraphCheckpoint>(dir, parseGraphCheckpoint, 'checkpointId')
  }

  async save(checkpoint: GraphCheckpoint): Promise<void> {
    await this.store.save(checkpoint.id, checkpoint)
  }

  async load(id: string): Promise<GraphCheckpoint | undefined> {
    return this.store.load(id)
  }

  async loadLatest(graphId: string): Promise<GraphCheckpoint | undefined> {
    const ids = await this.list(graphId)
    const last = ids.at(-1)
    if (last === undefined) return undefined
    return this.store.load(last)
  }

  async list(graphId: string): Promise<string[]> {
    const ids = await this.store.listIds()
    const matches: Array<{ id: string; stepIndex: number; createdAt: number }> = []
    for (const id of ids) {
      const cp = await this.store.load(id)
      if (cp?.graphId === graphId) matches.push({ id, stepIndex: cp.stepIndex, createdAt: cp.createdAt })
    }
    return matches.sort((a, b) => a.stepIndex - b.stepIndex || a.createdAt - b.createdAt).map(m => m.id)
  }
}
