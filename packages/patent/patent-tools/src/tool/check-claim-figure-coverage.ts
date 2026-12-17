/**
 * `check_claim_figure_coverage`：核对权利要求的技术特征是否能在图面指认到附图标记。
 *
 * 输入是调用方给出的两列事实（特征文本、该特征对应的标号）与各图的标号清单，
 * 工具只算覆盖结论，不调用模型。补的是标号级检查够不到的一层：
 * `check_patent_figure_consistency` 回答「同一标号跨图是否同名」，
 * `validate_specification` 回答「标号在图与说明书之间是否对齐」，两者都不回答
 * 「权利要求里的某个技术特征能不能在图面指认到元素」。
 * @module @deepseek-ai/dsh-patent-tools/tool/check-claim-figure-coverage
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { checkClaimFigureCoverage } from '../figure/claim-figure-coverage.ts'
import type { ClaimFigureCoverageFinding, ClaimFigureCoverageReport, FigureMarkEntry } from '../figure/claim-figure-coverage.ts'
import type { AnalysisRelationKind, RelationDirection } from '../figure/relations.ts'
import { findingListSchema } from './internal/analysis-schemas.ts'
import { figureMarkListParameter, requireFigureList, toFigureMarkEntries } from './internal/figure-mark-list.ts'
import type { FigureListRelationInput } from './internal/figure-mark-list.ts'
import { RELATION_INPUT_SCHEMA } from './internal/relation-schemas.ts'
import { reportSection, textReport } from './internal/tool-output.ts'

/** 输入：特征到标号与可选关系的指认清单与各图标号和关系清单。 */
export type CheckClaimFigureCoverageInput = {
  /** 权利要求技术特征与它对应的附图标记及可选关系。 */
  bindings: readonly {
    /** 权利要求标识（如 `claim_1`）。 */
    claim_id: string
    /** 技术特征原文。 */
    feature: string
    /** 该特征在图面上的标号；至少一个。 */
    ref_numbers: readonly string[]
    /** 指定图号时，标号与关系只在该图核对。 */
    figure_number?: number | undefined
    /** 该特征声明的图内关系。 */
    relation?: {
      source: string
      target: string
      kind: AnalysisRelationKind
      direction?: RelationDirection | undefined
    } | undefined
  }[]
  /** 各图的标号与可选关系清单（`analyze_patent_figure` 的结果）。 */
  figures: readonly {
    figure_number: number
    components: readonly { refNumber: string; name?: string | undefined }[]
    relations?: readonly FigureListRelationInput[] | undefined
  }[]
}

const DESCRIPTION = '核对权利要求技术特征在图面的覆盖：bindings 逐条给出「权利要求标识 + 技术特征 + 该特征对应的附图标记」（可选 figure_number 与 relation 声明），figures 给出各图识别到的标号与可选关系。工具分别检查 ① 特征是否有空文本或未指定标号；② 指定标号是否出现在指定图面（未指定图号时检查任一张）；③ 声明关系是否存在于同一图面。输出把三个结论拆分：referenceStatus（标号存在性）、relationStatus（关系存在性）、semanticReviewStatus（人工语义确认，本工具缺省 not_assessed，不从确定性结果推定通过）。它不判断标号或关系是否在语义上体现了该特征——那由人工确认；也不做特征拆分，特征由调用方逐条给出。纯确定性校验，不调用模型。'

/**
 * Build the `check_claim_figure_coverage` tool.
 * @returns a registry-ready tool definition.
 */
export function createCheckClaimFigureCoverageTool(): ToolDefinition {
  return defineTool({
    name: 'check_claim_figure_coverage',
    description: DESCRIPTION,
    parameters: {
      bindings: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            claim_id: { type: 'string', required: true, description: '权利要求标识（如 claim_1）' },
            feature: { type: 'string', required: true, description: '技术特征原文' },
            ref_numbers: {
              type: 'array',
              required: true,
              items: { type: 'string' },
              description: '该特征在图面上的附图标记（至少一个）',
            },
            figure_number: { type: 'integer', description: '图号；给出时标号与关系只在该图核对' },
            relation: { ...RELATION_INPUT_SCHEMA, description: '该特征声明的图内关系（可选）' },
          },
        },
        description: '特征到标号的指认清单；至少一条',
      },
      figures: figureMarkListParameter('本图识别出的标号与可选关系清单', '各图的标号与可选关系清单；至少一张，图号不得重复', true),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          boundFeatureCount: { type: 'integer', required: true },
          unboundFeatureCount: { type: 'integer', required: true },
          findings: findingListSchema({
            check: {
              type: 'string',
              required: true,
              enum: [
                'feature-empty',
                'feature-unbound',
                'ref-not-on-figure',
                'missing-relation',
                'unexpected-relation',
                'reversed-relation',
                'relation-kind-mismatch',
                'relation-figure-mismatch',
              ],
            },
            claimId: { type: 'string', required: true },
            feature: { type: 'string', required: true },
            ref: { type: 'string' },
            figureNumber: { type: 'integer' },
            message: { type: 'string', required: true },
          }),
          summary: { type: 'string', required: true },
          referenceStatus: {
            type: 'string',
            required: true,
            enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
            description: '标号是否存在于指定图面；无 bindings 时为 not_assessed',
          },
          relationStatus: {
            type: 'string',
            required: true,
            enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
            description: '声明关系是否存在于图面；无关系声明时为 not_applicable',
          },
          semanticReviewStatus: {
            type: 'string',
            required: true,
            enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
            description: '人工语义确认结论；本工具缺省 not_assessed，不由确定性检查推定通过',
          },
        },
      },
      render: (_args, value) => {
        const lines = [
          `权项要素图面覆盖：${String(value.boundFeatureCount)} 条已指认 / ${String(value.boundFeatureCount + value.unboundFeatureCount)} 条特征`,
          `状态：标号 ${value.referenceStatus} / 关系 ${value.relationStatus} / 语义复核 ${value.semanticReviewStatus}`,
          '',
          value.summary,
        ]
        const sectionOf = (check: ClaimFigureCoverageFinding['check']): string[] =>
          value.findings.filter(finding => finding.check === check).map(finding => `- ${finding.message}`)
        let conclusion: string[] = []
        if (value.findings.length === 0) {
          if (value.referenceStatus === 'passed' && (value.relationStatus === 'passed' || value.relationStatus === 'not_applicable')) {
            conclusion = ['- 权项要素图面覆盖检查通过']
          } else if (value.referenceStatus === 'not_assessed' || value.relationStatus === 'not_assessed') {
            conclusion = ['- 未评估：缺少可比对的标号或关系数据，本结论不等于通过']
          }
        }
        const sections = [
          ...reportSection('空特征', sectionOf('feature-empty')),
          ...reportSection('未指定标号', sectionOf('feature-unbound')),
          ...reportSection('标号不在图面', sectionOf('ref-not-on-figure')),
          ...reportSection('关系缺失', sectionOf('missing-relation')),
          ...reportSection('关系反接或方向不符', sectionOf('reversed-relation')),
          ...reportSection('关系类型不符', sectionOf('relation-kind-mismatch')),
          ...reportSection('关系图号不符', sectionOf('relation-figure-mismatch')),
          ...reportSection('结论', conclusion),
        ]
        return textReport(lines, sections)
      },
    },
    execute(args) {
      if (args.bindings.length === 0) {
        throw new PatentToolError('invalid_tool_input', 'bindings 至少需要一条技术特征', { tool: 'check_claim_figure_coverage' })
      }
      requireFigureList(args.figures, 'check_claim_figure_coverage')
      const entries: FigureMarkEntry[] = toFigureMarkEntries(args.figures)
      const report = checkClaimFigureCoverage(
        args.bindings.map((binding) => {
          const relation = binding.relation
          let relationValue: {
            source: string
            target: string
            kind: AnalysisRelationKind
            direction?: RelationDirection | undefined
          } | undefined
          if (relation !== undefined) {
            relationValue = { source: relation.source, target: relation.target, kind: relation.kind }
            if (relation.direction !== undefined) relationValue.direction = relation.direction
          }
          return {
            claimId: binding.claim_id,
            feature: binding.feature,
            refNumbers: binding.ref_numbers,
            ...(binding.figure_number === undefined ? {} : { figureNumber: binding.figure_number }),
            ...(relationValue === undefined ? {} : { relation: relationValue }),
          }
        }),
        entries,
      )
      return Promise.resolve(toOutput(report))
    },
  })
}

/** 报告窄化为工具输出；可选字段只在存在时出现，避免空串冒充标号。 */
function toOutput(report: ClaimFigureCoverageReport): {
  boundFeatureCount: number
  unboundFeatureCount: number
  findings: ClaimFigureCoverageReport['findings']
  summary: string
  referenceStatus: ClaimFigureCoverageReport['referenceStatus']
  relationStatus: ClaimFigureCoverageReport['relationStatus']
  semanticReviewStatus: ClaimFigureCoverageReport['semanticReviewStatus']
} {
  return {
    boundFeatureCount: report.boundFeatureCount,
    unboundFeatureCount: report.unboundFeatureCount,
    findings: report.findings.map(finding => ({ ...finding })),
    summary: report.summary,
    referenceStatus: report.referenceStatus,
    relationStatus: report.relationStatus,
    semanticReviewStatus: report.semanticReviewStatus,
  }
}
