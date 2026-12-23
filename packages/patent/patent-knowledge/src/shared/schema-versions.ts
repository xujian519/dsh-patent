/**
 * 知识库 schema 版本集中声明（单一来源）。
 *
 * - 当前版本号（schema 结构变化时 +1，并用重发数据文件的方式升级）；
 * - application_id 魔数（防误开他库；存量库为 0 时宽容跳过）。
 *
 * 版本语义见 shared/db-version.ts：版本不符拒绝打开。
 * @module @deepseek-ai/dsh-patent-knowledge/shared/schema-versions
 */

import type { OpenKnowledgeDbSpec } from './db-version.ts'

/**
 * knowledge.db 的完整 spec 对象（satisfies OpenKnowledgeDbSpec），供
 * openKnowledgeDb(path, KNOWLEDGE_DB, opts) 直接消费。
 */
export const KNOWLEDGE_DB = {
  version: 1,
  applicationId: 0x53415449, // "SATI"
} as const satisfies OpenKnowledgeDbSpec
