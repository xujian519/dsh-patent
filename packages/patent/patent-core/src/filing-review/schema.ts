/**
 * 提交前审核 receipt 的工具输出 JSON schema。
 *
 * 成文与工作流两个工具共用同一份 schema，避免报告字段漂移。
 * @module @deepseek-ai/dsh-patent-core/filing-review/schema
 */

import { FILING_REVIEW_GATES } from './gates.ts'

/** 单门 verdict 的 JSON schema。 */
const GATE_VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    gate: { type: 'string', required: true, enum: [...FILING_REVIEW_GATES] },
    status: { type: 'string', required: true, enum: ['passed', 'failed', 'unassessed'] },
    evidence: { type: 'string', required: true },
  },
} as const

/** 修订账本状态 JSON schema。 */
const REVISION_LEDGER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', required: true, enum: ['cleared', 'uncleared', 'unassessed'] },
    roundCount: { type: 'integer', required: true },
    persisting: { type: 'integer', required: true },
    dismissed: { type: 'integer', required: true },
    unclassified: { type: 'integer', required: true },
  },
} as const

/** 已发布的申请文件审核 receipt JSON schema。 */
export const FILING_REVIEW_RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    version: { type: 'integer', required: true, enum: [1] },
    manifestId: { type: 'string', required: true, enum: ['patent_filing_review_v1'] },
    caseId: { type: 'string', required: true },
    runId: { type: 'string' },
    evaluated: { type: 'boolean', required: true, enum: [true] },
    draftDigest: { type: 'string', required: true },
    projectionVersion: { type: 'integer', required: true, enum: [1] },
    completed: { type: 'boolean', required: true },
    degradedSteps: { type: 'array', required: true, items: { type: 'string' } },
    verdicts: { type: 'array', required: true, items: GATE_VERDICT_SCHEMA },
    failed: { type: 'integer', required: true },
    unassessed: { type: 'integer', required: true },
    revisionLedger: { ...REVISION_LEDGER_SCHEMA, required: true },
    readiness: {
      type: 'string',
      required: true,
      enum: ['checks-clear', 'revision-required', 'blocking-follow-up', 'undetermined'],
    },
  },
} as const

/** 带内容寻址引用的审核 receipt 报告 schema。 */
export const FILING_REVIEW_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    receiptRef: { type: 'string', required: true },
    receipt: { ...FILING_REVIEW_RECEIPT_SCHEMA, required: true },
  },
} as const
