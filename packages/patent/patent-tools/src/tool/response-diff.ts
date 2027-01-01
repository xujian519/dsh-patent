/**
 * `response_diff` tool: deterministic comparison of two claim-set artifacts from
 * the case-level store. Both arguments are `name@digest` references; the tool
 * reads the exact stored text and never falls back to the newest version of a
 * named artifact. The comparison itself lives in `@deepseek-ai/dsh-patent-core`
 * (`claim-diff/`) and calls no model.
 * @module @deepseek-ai/dsh-patent-tools/tool/response-diff
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  diffClaims,
  formatClaimDiffReport,
  type ClaimDiffReport,
} from '@deepseek-ai/dsh-patent-core'
import { ArtifactError, type ArtifactStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'
import { artifactStore, resolveCaseDir } from './internal/workflow-helpers.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { requireNonBlankText } from './internal/tool-input.ts'

/** Input of the response_diff tool. */
export type ResponseDiffInput = {
  /** Case identity resolving `<caseDir>/artifacts/` with the same conventions as patent_workflow_run. */
  caseId: string
  /** Previous-round claim artifact reference, `<name>@<12-hex digest>`. */
  previous: string
  /** Current-round claim artifact reference, `<name>@<12-hex digest>`. */
  current: string
}

/** Output of the response_diff tool: the pure comparison report. */
export type ResponseDiffOutput = ClaimDiffReport

/** Tool dependencies. */
export interface ResponseDiffDeps {
  /** Working directory (default process.cwd()); case ids resolve under it. */
  cwd?: string
  /** Per-call working-directory resolver; the composition uses the session directory. */
  resolveCwd?: ToolCwdResolver
  /** Deployment's `workbenchCaseRoot`; confines the case id to a single directory name when set. */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
}

const DESCRIPTION = [
  '确定性比对两份权利要求制品（不调用模型）：按规范化正文对齐，输出新增、删除、修改、编号调整与未改五类。',
  '`previous` 与 `current` 都是案件级制品引用 `name@digest`（形如 `oa_previous_claims@0123456789ab`），工具按 `caseId` 定位 `<caseDir>/artifacts/` 并读取精确版本；引用缺失或 digest 不符直接报错，不回退到最新一版。',
  '权项引用中的编号在比对前替换为占位符，因此纯编号重排归入编号调整，不计为删除加新增。',
  '比对只说明文本变化，不判断修改是否超范围；`basisHint` 是 A33 检查的候选定位，不是法律结论。A33 的判定由 amendment-basis 阶段按修改后权利要求全文与原申请文件核对，本工具的输出不进入该判定。',
].join('')

/** Map one artifact read failure to the tool's stable error code. */
function artifactFailure(error: unknown, field: string, ref: string): PatentToolError {
  const details = { tool: 'response_diff', ref }
  if (error instanceof ArtifactError) {
    const code = error.code === 'missing-artifact'
      || error.code === 'digest-mismatch'
      || error.code === 'index-unreadable'
      ? 'file_not_found'
      : 'invalid_tool_input'
    return new PatentToolError(code, `response_diff: ${field} 制品 ${ref}: ${error.message}`, details)
  }
  /* v8 ignore next -- filesystem errors are Error values; the String fallback guards a contract violation. */
  const detail = error instanceof Error ? error.message : String(error)
  return new PatentToolError('tool_execution_failed', `response_diff: ${field} 制品 ${ref} 读取失败: ${detail}`, details)
}

/** Read one exact artifact version. */
async function loadArtifact(store: ArtifactStore, caseDir: string, ref: string, field: string): Promise<string> {
  try {
    return (await store.getArtifact(caseDir, ref)).text
  } catch (error) {
    throw artifactFailure(error, field, ref)
  }
}

/**
 * Build the `response_diff` tool.
 * @param deps - optional working-directory injection for case resolution.
 * @returns a registry-ready tool definition.
 */
export function createResponseDiffTool(deps: ResponseDiffDeps = {}): ToolDefinition {
  return defineTool({
    name: 'response_diff',
    description: DESCRIPTION,
    parameters: {
      caseId: {
        type: 'string',
        required: true,
        description: '案件 id（单段目录名）；需要案件目录路径时由部署开启 allowCasePath。与 patent_workflow_run 使用相同的路径解析规则。',
      },
      previous: {
        type: 'string',
        required: true,
        description: '上一轮权项制品引用 `<name>@<12-hex digest>`；通常为 oa_previous_claims@digest。',
      },
      current: {
        type: 'string',
        required: true,
        description: '本轮权项制品引用 `<name>@<12-hex digest>`；通常为 claims_draft@digest。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          comparable: { type: 'boolean', required: true },
          changed: { type: 'boolean', required: true },
          diffs: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: {
                  type: 'string',
                  required: true,
                  enum: ['added', 'removed', 'amended', 'renumbered', 'unchanged'],
                },
                claimNo: { type: 'number', required: true },
                previousNo: { type: 'number' },
                before: { type: 'string' },
                after: { type: 'string' },
                basisHint: {
                  type: 'string',
                  enum: ['claims', 'specification', 'unresolved'],
                },
              },
            },
          },
          added: { type: 'number', required: true },
          removed: { type: 'number', required: true },
          amended: { type: 'number', required: true },
          renumbered: { type: 'number', required: true },
          unchanged: { type: 'number', required: true },
          previousParsed: { type: 'boolean', required: true },
          nextParsed: { type: 'boolean', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatClaimDiffReport(value) }],
    },
    async execute(args, exec) {
      const cwd = await callCwd(deps, exec)
      requireNonBlankText(args.caseId, 'response_diff', 'response_diff: caseId 为空（须为案件 id）')
      requireNonBlankText(args.previous, 'response_diff', 'response_diff: previous 为空（须为上一轮权项制品引用）')
      requireNonBlankText(args.current, 'response_diff', 'response_diff: current 为空（须为本轮权项制品引用）')
      const caseDir = resolveCaseDir(args.caseId, cwd, deps.workRoot, deps.allowCasePath === true)
      const store = artifactStore(cwd, deps.workRoot, deps.allowCasePath === true)
      const [previous, current] = await Promise.all([
        loadArtifact(store, caseDir, args.previous, 'previous'),
        loadArtifact(store, caseDir, args.current, 'current'),
      ])
      return diffClaims(previous, current)
    },
  })
}
