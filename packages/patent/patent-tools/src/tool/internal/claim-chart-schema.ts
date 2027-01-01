/**
 * `claim_chart_build` 的图表输出 schema。
 *
 * 图表由 `patent-core` 的协议类型定义，工具 schema 在这里逐字段投影；词表直接
 * 复用协议模块，`projectClaimChart` 以双向赋值锁住 schema 与领域类型。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/claim-chart-schema
 */

import {
  CHART_MODES,
  CLAIM_TYPES,
  ELEMENT_KINDS,
  GAP_KINDS,
  MAPPINGS,
  TARGET_KINDS,
  type ClaimChart,
} from '@deepseek-ai/dsh-patent-core'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { toJsonValue } from './json-value.ts'

/** Required string array used by chart fields. */
const STRING_ARRAY_SCHEMA = {
  type: 'array',
  items: { type: 'string' },
} as const

/** Required number array used by claim-reference fields. */
const NUMBER_ARRAY_SCHEMA = {
  type: 'array',
  items: { type: 'number' },
} as const

/** One claim element. */
const CLAIM_ELEMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    claimNo: { type: 'integer', required: true },
    text: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: ELEMENT_KINDS },
    disputedTerm: { type: 'string' },
  },
} as const

/** One mapping target. */
const CHART_TARGET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: TARGET_KINDS },
    sourcePath: { type: 'string' },
    text: { type: 'string' },
    title: { type: 'string' },
  },
} as const

/** One row-level mapping. */
const CHART_ROW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    elementId: { type: 'string', required: true },
    targetId: { type: 'string', required: true },
    quote: { type: 'string', required: true },
    pinCite: { type: 'string', required: true },
    mapping: { type: 'string', required: true, enum: MAPPINGS },
    state: { type: 'string', required: true, enum: MAPPINGS },
    verified: { type: 'boolean', required: true },
    note: { type: 'string' },
  },
} as const

/** One evidence gap. */
const GAP_ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    elementId: { type: 'string', required: true },
    targetId: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: GAP_KINDS },
    reason: { type: 'string', required: true },
    suggestion: { type: 'string', required: true },
  },
} as const

/** One malformed claim-reference range. */
const CLAIM_REFERENCE_DEFECT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'descending-range' },
        raw: { type: 'string', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'oversized-range' },
        raw: { type: 'string', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'unsafe-range' },
        raw: { type: 'string', required: true },
      },
    },
  ],
} as const

/** One claim's type and reference relation. */
const CLAIM_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimNo: { type: 'integer', required: true },
    claimType: { type: 'string', required: true, enum: CLAIM_TYPES },
    refersTo: { ...NUMBER_ARRAY_SCHEMA, required: true },
    referenceDefects: { type: 'array', items: CLAIM_REFERENCE_DEFECT_SCHEMA },
  },
} as const

/** One alternative covered by a multi-dependent claim. */
const CLAIM_ALTERNATIVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    referredClaimNos: { ...NUMBER_ARRAY_SCHEMA, required: true },
    covered: { type: 'boolean', required: true },
    missing: { ...STRING_ARRAY_SCHEMA, required: true },
    missingReferredClaims: NUMBER_ARRAY_SCHEMA,
  },
} as const

/** Single-reference novelty coverage for one claim. */
const CLAIM_NOVELTY_COVERAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimNo: { type: 'integer', required: true },
    covered: { type: 'boolean', required: true },
    missing: { ...STRING_ARRAY_SCHEMA, required: true },
    includesReferredClaims: { type: 'boolean', required: true },
    referredClaimNos: { ...NUMBER_ARRAY_SCHEMA, required: true },
    missingReferredClaims: NUMBER_ARRAY_SCHEMA,
    unassessed: { type: 'boolean', const: true },
    alternatives: { type: 'array', items: CLAIM_ALTERNATIVE_SCHEMA },
  },
} as const

/** One defect in the claim-reference graph. */
const CLAIM_REF_ISSUE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'self-reference' },
        claimNo: { type: 'integer', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'missing-reference' },
        claimNo: { type: 'integer', required: true },
        refersTo: { ...NUMBER_ARRAY_SCHEMA, required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'later-reference' },
        claimNo: { type: 'integer', required: true },
        refersTo: { ...NUMBER_ARRAY_SCHEMA, required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'reference-cycle' },
        claimNos: { ...NUMBER_ARRAY_SCHEMA, required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'reference-range' },
        claimNo: { type: 'integer', required: true },
        raw: { type: 'string', required: true },
        problem: { type: 'string', required: true, enum: ['descending-range', 'oversized-range', 'unsafe-range'] },
      },
    },
  ],
} as const

/** One dependent-claim statutory-path problem. */
const DEPENDENT_CLAIM_ISSUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true, const: 'additional-features-only' },
    claimNo: { type: 'integer', required: true },
    referredClaimNo: { type: 'integer', required: true },
    targetId: { type: 'string', required: true },
    detail: { type: 'string', required: true },
  },
} as const

/** Novelty coverage against one target. */
const NOVELTY_TARGET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    targetId: { type: 'string', required: true },
    title: { type: 'string' },
    claims: { type: 'array', required: true, items: CLAIM_NOVELTY_COVERAGE_SCHEMA },
  },
} as const

/** Distinguishing features for one claim. */
const DISTINGUISHING_CLAIM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimNo: { type: 'integer', required: true },
    elementIds: { ...STRING_ARRAY_SCHEMA, required: true },
    unassessed: { type: 'boolean', const: true },
    alternatives: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          referredClaimNos: { ...NUMBER_ARRAY_SCHEMA, required: true },
          elementIds: { ...STRING_ARRAY_SCHEMA, required: true },
        },
      },
    },
  },
} as const

/** Invalidity / reexamination conclusion embedded in the chart. */
const INVALIDITY_CONCLUSION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    primaryTargetId: { type: 'string' },
    novelty: { type: 'array', required: true, items: NOVELTY_TARGET_SCHEMA },
    distinguishing: { type: 'array', required: true, items: DISTINGUISHING_CLAIM_SCHEMA },
    dependentClaimIssues: { type: 'array', required: true, items: DEPENDENT_CLAIM_ISSUE_SCHEMA },
    claimRefIssues: { type: 'array', required: true, items: CLAIM_REF_ISSUE_SCHEMA },
  },
} as const

/** Complete claim chart schema. */
export const CLAIM_CHART_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    chartId: { type: 'string', required: true },
    mode: { type: 'string', required: true, enum: CHART_MODES },
    invalidityConclusion: INVALIDITY_CONCLUSION_SCHEMA,
    caseId: { type: 'string', required: true },
    elements: { type: 'array', required: true, items: CLAIM_ELEMENT_SCHEMA },
    claimNos: { ...NUMBER_ARRAY_SCHEMA, required: true },
    claims: { type: 'array', required: true, items: CLAIM_REF_SCHEMA },
    targets: { type: 'array', required: true, items: CHART_TARGET_SCHEMA },
    rows: { type: 'array', required: true, items: CHART_ROW_SCHEMA },
    gaps: { type: 'array', required: true, items: GAP_ENTRY_SCHEMA },
    draftNotice: { type: 'string', required: true },
  },
} as const

/** Chart value inferred from {@link CLAIM_CHART_SCHEMA}. */
export type ClaimChartSchemaValue = InferValue<typeof CLAIM_CHART_SCHEMA>

/**
 * Snapshot a domain chart as the schema-inferred tool value.
 *
 * Both assignments are compile-time checks: the domain chart must satisfy the
 * schema, and the schema value must remain usable as a domain chart. The JSON
 * snapshot keeps the old detached-value behavior.
 * @param value - domain chart to project.
 * @returns a detached chart typed by the tool schema.
 * @throws PatentToolError when the chart cannot round-trip through JSON.
 */
export function projectClaimChart(value: ClaimChart): ClaimChartSchemaValue {
  const projected: ClaimChartSchemaValue = toJsonValue(value)
  const domain: ClaimChart = projected
  return domain
}
