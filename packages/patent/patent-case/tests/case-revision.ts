/**
 * 案件对象、`case.revision` 记录与记录生产者的共用写入，供各域测试夹具复用。
 * @module @deepseek-ai/dsh-patent-case/tests/case-revision
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ActorId, CaseHostWriter, DeviceId, Digest, RecordProducer, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'

/**
 * 构造一个服务型记录生产者。
 * @param id - 写入记录的服务标识。
 * @returns 带固定版本与测试身份的服务生产者。
 */
export function serviceProducer(id: string): RecordProducer {
  return {
    kind: 'service',
    id,
    version: '0.3.0',
    actorName: '测试用户',
    actorId: brandString<ActorId>('actor_11111111111111111111111111111111'),
    deviceId: brandString<DeviceId>('device_22222222222222222222222222222222'),
  }
}

/** 一次修订记录所需的字段。 */
export interface CaseRevisionInput {
  /** 修订标识。 */
  readonly revisionId: RevisionId
  /** 资源标识。 */
  readonly resourceId: ResourceId
  /** 对象摘要。 */
  readonly snapshotDigest: Digest
  /** 记录的媒体类型。 */
  readonly mediaType: string
  /** 对象字节数。 */
  readonly byteLength: number
  /** 记录的生产者。 */
  readonly producer: RecordProducer
  /** 记录的创建时间。 */
  readonly createdAt: string
  /** 父修订标识；缺省为空。 */
  readonly parentRevisionIds?: readonly RevisionId[]
  /** 领域记录引用；缺省为空。 */
  readonly domainRecordIds?: readonly Digest[]
}

/** 一次对象写入与修订登记所需的字段。 */
export interface CaseObjectRevisionInput extends Omit<CaseRevisionInput, 'snapshotDigest' | 'byteLength'> {
  /** 对象字节。 */
  readonly bytes: Uint8Array
}

/**
 * 登记一条 `case.revision` 记录。
 * @param host - 案件宿主写入器。
 * @param context - 本次写操作的上下文。
 * @param workspace - 案件工作区。
 * @param input - 修订字段与记录元数据。
 */
export async function putCaseRevisionRecord(
  host: CaseHostWriter,
  context: unknown,
  workspace: string,
  input: CaseRevisionInput,
): Promise<void> {
  await host.putCaseRecord(context, workspace, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      revisionId: input.revisionId,
      resourceId: input.resourceId,
      parentRevisionIds: [...(input.parentRevisionIds ?? [])],
      snapshotDigest: input.snapshotDigest,
      mediaType: input.mediaType,
      byteLength: input.byteLength,
      domainRecordIds: [...(input.domainRecordIds ?? [])],
    },
  })
}

/**
 * 写入对象字节并登记其 `case.revision` 记录。
 * @param host - 案件宿主写入器。
 * @param context - 本次写操作的上下文。
 * @param workspace - 案件工作区。
 * @param input - 对象字节、修订字段与记录元数据。
 * @returns 对象摘要。
 */
export async function putCaseObjectRevision(
  host: CaseHostWriter,
  context: unknown,
  workspace: string,
  input: CaseObjectRevisionInput,
): Promise<Digest> {
  const object = await host.putCaseObject(context, workspace, input.bytes)
  await putCaseRevisionRecord(host, context, workspace, {
    revisionId: input.revisionId,
    resourceId: input.resourceId,
    snapshotDigest: object.digest,
    mediaType: input.mediaType,
    byteLength: input.bytes.byteLength,
    producer: input.producer,
    createdAt: input.createdAt,
    ...(input.parentRevisionIds === undefined ? {} : { parentRevisionIds: input.parentRevisionIds }),
    ...(input.domainRecordIds === undefined ? {} : { domainRecordIds: input.domainRecordIds }),
  })
  return object.digest
}
