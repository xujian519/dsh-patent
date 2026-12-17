/**
 * `compare_patent_figure_analysis`：把出图时声明的标号清单与识图结果做确定性比对。
 *
 * 闭环由模型串联：`generate_patent_figure` 产出图与期望清单 → `analyze_patent_figure`
 * 读图 → 本工具回答「画出来的和声明的是否一致」。不调用模型；连接关系暂不比对。
 * @module @deepseek-ai/dsh-patent-tools/tool/compare-patent-figure-analysis
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { compareFigureAnalysis } from '../figure/figure-comparison.ts'
import type { FigureComparisonReport, FigureMark } from '../figure/figure-comparison.ts'
import type { AnalysisRelationKind, RelationDirection } from '../figure/relations.ts'
import { FINDING_FIELDS, MARK_COMPONENT_SCHEMA, REPORT_TAIL_FIELDS } from './internal/analysis-schemas.ts'
import { RELATION_FIGURE_INPUT_SCHEMA } from './internal/relation-schemas.ts'

/** 输入：期望与识图两侧的标号清单（字段名与 `analyze_patent_figure` 的输出一致）。 */
/** 一侧的关系条目（字段名与 `analyze_patent_figure` 的连接输出一致）。 */
type CompareRelationInput = {
  source: string
  target: string
  kind: AnalysisRelationKind
  direction?: RelationDirection | undefined
  figureNumber?: number | undefined
  description?: string | undefined
}

export type ComparePatentFigureAnalysisInput = {
  /** 出图时声明的期望。 */
  expected: {
    figureType?: string | undefined
    figureNumber?: number | undefined
    components: readonly { refNumber: string; name?: string | undefined }[]
    relations?: readonly CompareRelationInput[] | undefined
  }
  /** analyze_patent_figure 的识别结果。 */
  analysis: {
    figureType?: string | undefined
    figureNumber?: number | undefined
    components: readonly { refNumber: string; name?: string | undefined }[]
    relations?: readonly CompareRelationInput[] | undefined
  }
}


/** 一侧的 schema：图型可选，标号清单必填。 */
const SIDE_SCHEMA = {
  type: 'object',
  required: true,
  additionalProperties: false,
  properties: {
    figureType: { type: 'string', description: '图型名称（如 flowchart、cross_section）；两侧都给出时比对，缺省不判' },
    figureNumber: { type: 'integer', description: '图号；该侧关系未单独声明 figureNumber 时用它比对跨图关系' },
    components: {
      type: 'array',
      required: true,
      items: MARK_COMPONENT_SCHEMA,
      description: '该侧的标号清单',
    },
    relations: {
      type: 'array',
      items: RELATION_FIGURE_INPUT_SCHEMA,
      description: '该侧的关系清单；两侧都给出时比对缺关系、多关系、反接或方向不符、类型不符与跨图错配',
    },
  },
} as const

const DESCRIPTION = '比对出图期望与识图结果：expected 给出生成附图时声明的图型、标号与关系清单，analysis 给出 analyze_patent_figure 的识别结果，本工具逐项报告缺标、多标、名称不符、图型不符与关系差异（missing-relation、unexpected-relation、reversed-relation、relation-kind-mismatch、relation-figure-mismatch）。关系比对按 source+target+kind+direction+figureNumber；识图侧关系类型为 unknown 或缺方向时记未评估，不按无关系处理。纯确定性比对，不调用模型。闭环用法：generate_patent_figure → analyze_patent_figure → 本工具。输出四态 status：无发现为 passed；有阻断发现为 failed；两侧都没有可比对标号与关系，或关系无法可靠判断时为 not_assessed，不得当作通过；relationStatus 单独给出关系比对结论。consistent 保留一个发布周期，等于 status === "passed"。'

/**
 * Build the `compare_patent_figure_analysis` tool.
 * @returns a registry-ready tool definition.
 */
export function createComparePatentFigureAnalysisTool(): ToolDefinition {
  return defineTool({
    name: 'compare_patent_figure_analysis',
    description: DESCRIPTION,
    parameters: {
      expected: SIDE_SCHEMA,
      analysis: SIDE_SCHEMA,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          expectedCount: { type: 'integer', required: true },
          actualCount: { type: 'integer', required: true },
          expectedRelationCount: { type: 'integer', required: true },
          actualRelationCount: { type: 'integer', required: true },
          relationStatus: {
            type: 'string',
            enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
            description: '关系比对的独立结论；两侧都未给出 relations 时省略',
          },
          findings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ...FINDING_FIELDS,
                check: {
                  type: 'string',
                  required: true,
                  enum: [
                    'figure-type-mismatch',
                    'missing-mark',
                    'unexpected-mark',
                    'name-mismatch',
                    'missing-relation',
                    'unexpected-relation',
                    'reversed-relation',
                    'relation-kind-mismatch',
                    'relation-figure-mismatch',
                  ],
                },
                ref: { type: 'string', required: true },
              },
            },
          },
          ...REPORT_TAIL_FIELDS,
        },
      },
      render: (_args, value) => {
        const lines = ['图文比对：期望 vs 识图', '', value.summary]
        const findings = value.findings.map(finding => `- [${finding.check}] ${finding.message}`)
        const conclusion = value.status === 'passed'
          ? ['', '## 结论', '- 图文比对通过']
          : value.status === 'not_assessed'
            ? ['', '## 结论', '- 未评估：缺少可比对的标号或关系，或关系无法可靠判断，本结论不等于通过']
            : ['', '## 发现的问题', ...findings]
        return [{ type: 'text', text: [...lines, ...conclusion].join('\n') }]
      },
    },
    execute(args) {
      const report = compareFigureAnalysis({
        expected: toSide(args.expected),
        actual: toSide(args.analysis),
      })
      return Promise.resolve(toOutput(report))
    },
  })
}

/** 工具输入的标号窄化为比对模块的标记。 */
function toMarks(components: readonly { refNumber: string; name?: string | undefined }[]): FigureMark[] {
  return components.map(component => ({ refNumber: component.refNumber, name: component.name ?? '' }))
}

/** 把一侧输入映射为比对模块的侧对象；关系只保留比对所需字段。 */
function toSide(side: {
  figureType?: string | undefined
  figureNumber?: number | undefined
  components: readonly { refNumber: string; name?: string | undefined }[]
  relations?: readonly CompareRelationInput[] | undefined
}): {
  figureType?: string | undefined
  figureNumber?: number | undefined
  components: FigureMark[]
  relations?: {
    source: string
    target: string
    kind: string
    direction?: string | undefined
    figureNumber?: number | undefined
  }[]
} {
  return {
    ...(side.figureType === undefined ? {} : { figureType: side.figureType }),
    ...(side.figureNumber === undefined ? {} : { figureNumber: side.figureNumber }),
    components: toMarks(side.components),
    ...(side.relations === undefined
      ? {}
      : {
        relations: side.relations.map(relation => ({
          source: relation.source,
          target: relation.target,
          kind: relation.kind,
          ...(relation.direction === undefined ? {} : { direction: relation.direction }),
          ...(relation.figureNumber === undefined ? {} : { figureNumber: relation.figureNumber }),
        })),
      }),
  }
}

/** 报告窄化为工具输出（数组逐项复制，调用方不得改动内部状态）。 */
function toOutput(report: FigureComparisonReport): {
  expectedCount: number
  actualCount: number
  expectedRelationCount: number
  actualRelationCount: number
  relationStatus?: NonNullable<FigureComparisonReport['relationStatus']>
  findings: FigureComparisonReport['findings']
  status: FigureComparisonReport['status']
  summary: string
  consistent: boolean
} {
  return {
    expectedCount: report.expectedCount,
    actualCount: report.actualCount,
    expectedRelationCount: report.expectedRelationCount,
    actualRelationCount: report.actualRelationCount,
    ...(report.relationStatus === undefined ? {} : { relationStatus: report.relationStatus }),
    findings: report.findings.map(finding => ({ ...finding })),
    status: report.status,
    summary: report.summary,
    consistent: report.consistent,
  }
}
