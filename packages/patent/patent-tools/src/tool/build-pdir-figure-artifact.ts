/**
 * `build_pdir_figure_artifact` tool: 把生成侧规范化输入编译成可正式交付的 PDIR v2 制品。
 *
 * 两阶段：`prepare` 只编译 PDIR-S、挂回说明书证据并返回 `semanticDigest`；审批人用该
 * 摘要签发 `figure-semantic` receipt 后，`build` 再校验 receipt、经 Solver 求 PDIR-G、
 * 只从 PDIR-G 序列化 SVG，并把新 artifact 写入案卷的内容寻址存储。
 *
 * 正式构建要求每个部件、关系、视图与标注都有可重读的说明书证据；缺证据时拒绝，
 * 不退化成影子制品。原始 DOT 与内置模板没有 PDIR 求解器，正式构建同样拒绝。
 * @module @deepseek-ai/dsh-patent-tools/tool/build-pdir-figure-artifact
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { lookupCaseRoot, resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import type { ApprovalReceiptVerifier, CaseId } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import type { Config } from '../config.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import { resolveDrawingStyle } from '../figure/style.ts'
import { resolveConfiguredFigureStyle } from '../figure/style-io.ts'
import { resolveFigureWriteDir } from './figure-write-dir.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { artifactStore } from './internal/workflow-helpers.ts'
import { resolveFontPt } from './figure-run.ts'
import { DOT_ENGINES } from '../figure/dot-builder.ts'
import type { DotEngine } from '../figure/dot-builder.ts'
import {
  assertPanelSuffix,
  buildPdirFigureArtifact,
  isProjectionDrawingType,
  pdirFigureStem,
  pdirSolverReadiness,
  preparePdirFigure,
  readFigureInputJson,
  resolveFigureInputType,
  specificationSourceRef,
} from '../figure/pdir/artifact-build.ts'
import { resolveProjectionModelSources } from '../figure/pdir/projection-sources.ts'
import type { StructureRenderPort } from '../figure/freecad-renderer.ts'
import {
  renderFigureCapabilityReport,
  reportFigureCapabilities,
} from '../figure/capability-preflight.ts'
import type {
  FigureCapabilityLevel,
  FigureCapabilityReport,
  FigureDeploymentCapability,
} from '../figure/capability-preflight.ts'

/** 工具依赖：案卷解析、体例与求解端口。 */
export type BuildPdirFigureArtifactDeps = {
  /** 工作目录基准；缺省 `process.cwd()`。 */
  readonly cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  readonly resolveCwd?: ToolCwdResolver
  /** `workbenchCaseRoot`。 */
  readonly workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  readonly allowCasePath?: boolean
  /** 显式附图输出目录（绝对路径）；缺省写案卷 `04-撰写/`。 */
  readonly outputDir?: string
  /** 部署默认法域；缺省 `cnipa`。 */
  readonly targetOffice?: TargetOffice
  /** 部署配置；提供时按所级与案级体例解析。 */
  readonly config?: Config
  /** 工作区根；解析相对体例目录。 */
  readonly workspaceRoot?: string
  /** 实际字体文件摘要；正式交付的可复现性依赖它。 */
  readonly fontFiles?: readonly { readonly family: string; readonly sha256: string }[]
  /** Graphviz `json` 布局渲染器；Graphviz 图型正式构建必需。 */
  readonly renderLayout?: (dot: string, engine: string) => Promise<string>
  /** FreeCAD 投影端口；结构线稿/装配图正式构建必需。 */
  readonly renderStructure?: StructureRenderPort
  /** 是否启用结构线稿正式构建（默认关闭；与装配图开关独立）。 */
  readonly mechanicalStructureEnabled?: boolean
  /** 是否启用装配图正式构建（默认关闭；与结构线稿开关独立）。 */
  readonly mechanicalAssemblyEnabled?: boolean
  /** 部署对机械图型的实时可求解判定（开关、subprocess 与实际 FreeCAD 可执行文件）。 */
  readonly mechanicalReady?: (typeId: string) => boolean
  /** 审批校验能力；由宿主从 `patentFigureCapabilities` 取得。 */
  readonly approvals?: () => ApprovalReceiptVerifier | undefined
  /**
   * 能力预检读取的部署能力事实；由 `wiring.ts` 提供，只含布尔值（不含密钥值）。
   * 缺省时按未配置签发、未挂载审批服务、未发布成文能力提供方处理。
   */
  readonly deployment?: () => FigureDeploymentCapability
}

/** 一次构建请求。 */
export type BuildPdirFigureArtifactToolInput = {
  /** `prepare` 只返回摘要与缺口；`build` 产出 artifact；`capabilities` 只报告三层能力。 */
  readonly action: 'prepare' | 'build' | 'capabilities'
  /** 案号；决定案卷目录与 artifact 存储位置。 */
  readonly case_id: string
  /** `generate_patent_figure` 写出的规范化输入 JSON 路径；`capabilities` 省略时按无图案件检查。 */
  readonly figure_input?: string
  /** `generate_patent_figure` 报告的输入摘要；给定时拒绝已被改动的输入文件。 */
  readonly figure_input_sha256?: string
  /** 说明书 Markdown 路径；正式构建必须给出。 */
  readonly specification?: string
  /** `figure-semantic` receipt；`build` 必填。 */
  readonly semantic_receipt_ref?: string
  /** 申请类型；缺省 `invention`。 */
  readonly application_type?: 'invention' | 'utility_model'
  /** 目标法域；缺省取部署配置。 */
  readonly office?: TargetOffice
  /** 案级体例文件；只允许所级基准白名单字段。 */
  readonly case_style_file?: string
  /** 显式输出目录。 */
  readonly output_dir?: string
  /** 交付 SVG 文件名主干；缺省 `fig<图号>`。 */
  readonly filename?: string
}

/** 工具输出：prepare/build。 */
export type BuildPdirFigureArtifactToolOutput = {
  readonly action: 'prepare' | 'build'
  readonly figureId: string
  readonly figureNumber: number
  /** 面板后缀（FIG.1A → `A`）；单图省略。 */
  readonly panelSuffix?: string
  readonly semanticDigest: string
  readonly ready: boolean
  readonly missingEvidence: string[]
  readonly issues: string[]
  readonly artifactRef?: string
  readonly svgPath?: string
  readonly svgSha256?: string
  readonly inputPath?: string
  readonly geometryPath?: string
  /** 三层能力预检报告；在 prepare 阶段提前暴露可求解、可正式构建与可最终交付。 */
  readonly capabilities?: FigureCapabilityReport
}

/** 工具输出：capabilities。 */
export type BuildPdirFigureArtifactCapabilitiesOutput = {
  readonly action: 'capabilities'
  readonly capabilities: FigureCapabilityReport
}

/** 能力状态的一行摘要。 */
function capabilityStatus(level: FigureCapabilityLevel): string {
  if (level.available) return '可用'
  return `不可用（${level.blockers.map(blocker => blocker.reason).join('；')}）`
}

/** prepare/build 输出中的能力摘要。 */
function capabilitySummary(report: FigureCapabilityReport): string {
  return `能力预检：可求解 ${capabilityStatus(report.solvable)}；可正式构建 ${capabilityStatus(report.formallyBuildable)}；可最终交付 ${capabilityStatus(report.finalDeliverable)}`
}

/** 读取部署能力事实；缺省按未配置处理。 */
function deploymentCapability(deps: BuildPdirFigureArtifactDeps): FigureDeploymentCapability {
  if (deps.deployment !== undefined) return deps.deployment()
  return {
    approvalVerifier: deps.approvals?.() !== undefined,
    filingProviders: false,
    signingIssuer: false,
    signingKey: false,
    approvalService: false,
  }
}

/** 结构线稿/装配图在当前部署中是否已启用并接入 FreeCAD 端口。 */
function mechanicalReadyFor(typeId: string, deps: BuildPdirFigureArtifactDeps): boolean {
  if (deps.mechanicalReady !== undefined) return deps.mechanicalReady(typeId)
  if (deps.renderStructure === undefined) return false
  if (typeId === 'mechanical.structure') return deps.mechanicalStructureEnabled === true
  if (typeId === 'mechanical.assembly') return deps.mechanicalAssemblyEnabled === true
  return false
}

/** 按请求图型生成能力预检报告。 */
function capabilitiesFor(
  typeId: string | undefined,
  deps: BuildPdirFigureArtifactDeps,
): FigureCapabilityReport {
  return reportFigureCapabilities({
    ...(typeId === undefined ? {} : { typeId }),
    renderLayoutAvailable: deps.renderLayout !== undefined,
    freecadRenderAvailable: typeId !== undefined && mechanicalReadyFor(typeId, deps),
    fontFileCount: deps.fontFiles?.length ?? 0,
    deployment: deploymentCapability(deps),
  })
}

const DESCRIPTION = [
  '把 `generate_patent_figure` 写出的规范化输入编译成可正式交付的 PDIR v2 制品。',
  '',
  '三阶段：action="capabilities" 只按请求图型报告三层能力（可求解、可正式构建、可最终交付），每项阻塞给出具体补救；省略 figure_input 时按无图案件检查，不要求求解器、字体或 CAD。prepare 也携带同一能力报告，能力在动作前可见。action="prepare" 只编译 PDIR-S、按标号把说明书原文证据挂回每个部件/关系/视图/标注，并返回 semanticDigest 与仍缺证据的对象；审批人用该摘要签发 figure-semantic receipt 后，action="build" 再校验 receipt、经 Solver 求 PDIR-G、只从 PDIR-G 序列化 SVG，并把新 artifact 写入案卷的 artifacts/ 内容寻址存储。',
  '',
  '能力预检分别检查：图型求解器与 Graphviz 布局端口；实际字体文件摘要（Config.figureFontFiles）；语义审批提供方；签发配置（Config.figureApprovalIssuer / Config.figureApprovalKey 是否已配置，不读取或输出密钥值）；宿主审批服务；正式成文所需的完整能力提供方。缺少签认 receipt 不是服务未配置，build 仍按语义审批步骤提示。',
  '',
  '正式构建要求每个对象都有可重读的说明书证据；缺证据时拒绝，不退化成交付影子制品。原始 DOT 与内置模板没有 PDIR 求解器，正式构建同样拒绝。交付前仍需 record_figure_review 的 figure-delivery 审批；本工具只产生 artifact，不签发交付凭证。',
  '',
  'panels 模式写出的每个面板输入带 panel_suffix（如 "A"）：本工具按 `figN<suffix>` 命名交付物与源文件，图 id 为 `fig-N<suffix>`；每个面板单独 prepare/build（共享图号，各自一份 artifact 与语义 receipt）。',
].join('\n')

const PARAMETERS = {
  action: {
    type: 'string',
    required: true,
    enum: ['prepare', 'build', 'capabilities'],
    description: 'capabilities 只报告可求解/可正式构建/可最终交付与补救；prepare 返回 semanticDigest、证据缺口与能力预检；build 产出 artifact（需要 semantic_receipt_ref）',
  },
  case_id: {
    type: 'string',
    required: true,
    description: '案号；决定案卷目录与 artifacts/ 存储位置',
  },
  figure_input: {
    type: 'string',
    description: 'generate_patent_figure 返回的 figureInputPath；必须是规范化输入 JSON。prepare/build 必填；capabilities 省略时按无图案件检查',
  },
  figure_input_sha256: {
    type: 'string',
    description: 'generate_patent_figure 返回的 figureInputSha256；给定时内容与摘要不符即拒绝，避免构建与生成不是同一份输入',
  },
  specification: {
    type: 'string',
    description: '说明书 Markdown 路径；正式构建必须给出，证据按标号从正文抽取',
  },
  semantic_receipt_ref: {
    type: 'string',
    description: 'scope=figure-semantic 的 figure_review@<64 位摘要>；build 必填，必须覆盖 prepare 返回的 semanticDigest',
  },
  application_type: {
    type: 'string',
    enum: ['invention', 'utility_model'],
    description: '申请类型；缺省 invention。实用新型的附图规则更严格，正式构建应按实际类型给出',
  },
  office: {
    type: 'string',
    enum: ['cnipa', 'pct', 'uspto'],
    description: '目标法域；缺省取部署 figureTargetOffice，再缺省 cnipa',
  },
  case_style_file: {
    type: 'string',
    description: '案级体例文件；只允许所级基准白名单字段',
  },
  output_dir: {
    type: 'string',
    description: '交付 SVG 输出目录；缺省取部署 figureOutputDir，再缺省案卷 04-撰写/',
  },
  filename: {
    type: 'string',
    description: '交付 SVG 文件名主干；缺省 fig<图号>',
  },
} as const

/**
 * 解析案卷目录；与成文工具共用 `patent-core` 的 `lookupCaseRoot`，四条路径约定
 * 不再各写一份。
 * @param caseId - 案号。
 * @param workRoot - 部署工作根。
 * @param cwd - 工作目录。
 * @param allowCasePath - 是否允许案号携带路径形式；缺省 false。
 * @returns 案卷目录绝对路径。
 * @throws PatentToolError 无法确定案卷目录时。
 */
function resolveCase(caseId: string, workRoot: string | undefined, cwd: string, allowCasePath = false): string {
  const found = lookupCaseRoot({
    caseId,
    workRoot,
    cwd,
    allowCasePath,
    createNameError: message => new PatentToolError(
      'invalid_tool_input',
      message,
      { tool: 'build_pdir_figure_artifact' },
    ),
  })
  if (found.kind === 'unresolved') {
    throw new PatentToolError(
      'invalid_tool_input',
      '无法解析案卷目录：请传案号并配置 workbenchCaseRoot，或在案卷目录内调用',
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  // 共享解析器在无 workRoot 时把绝对路径或含分隔符的案号直接当路径；正式构建
  // 只接受位于工作目录（或工作根）内的案卷，否则 artifact 会被写到任意位置。
  const root = workRoot === undefined ? cwd : resolve(cwd, workRoot)
  return resolveConfinedPath(found.dir, root, '案卷目录', message => new PatentToolError(
    'invalid_tool_input',
    message,
    { tool: 'build_pdir_figure_artifact' },
  ))
}

/** 取输入里的图号；缺失或非法时拒绝。 */
function figureNumberFromInput(input: Readonly<Record<string, unknown>>): number {
  const value = input.figure_number
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new PatentToolError('invalid_tool_input', 'figure_input 缺少正整数 figure_number', { tool: 'build_pdir_figure_artifact' })
  }
  return value
}

/** 取面板后缀；panels 模式写出的输入带 `panel_suffix`，单图没有。 */
function panelSuffixFromInput(input: Readonly<Record<string, unknown>>): string | undefined {
  const value = input.panel_suffix
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new PatentToolError('invalid_tool_input', 'figure_input 的 panel_suffix 必须是字符串', { tool: 'build_pdir_figure_artifact' })
  }
  return assertPanelSuffix(value)
}

/** 取 DOT 布局引擎；未知值回退 `dot`。 */
function dotEngineFromInput(input: Readonly<Record<string, unknown>>): DotEngine {
  const value = input.engine
  return typeof value === 'string' && (DOT_ENGINES as readonly string[]).includes(value)
    ? value as DotEngine
    : 'dot'
}

/** 读取说明书；给出路径时必须可读且留在工作区或工作根内。 */
async function readSpecification(
  path: string | undefined,
  cwd: string,
): Promise<{ readonly text: string; readonly sourceRef: string } | undefined> {
  if (path === undefined) return undefined
  const confined = resolveConfinedPath(path, cwd, '说明书路径', message => new PatentToolError(
    'invalid_tool_input',
    message,
    { tool: 'build_pdir_figure_artifact' },
  ))
  let text: string
  try {
    text = await readFile(confined, 'utf8')
  } catch (error) {
    throw new PatentToolError(
      'file_not_found',
      /* v8 ignore next -- readFile 只以 Error 拒绝。 */
      `说明书不可读：${path}：${error instanceof Error ? error.message : String(error)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  return { text, sourceRef: specificationSourceRef(text) }
}

/**
 * 校验交付 SVG 文件名主干不含路径分隔符或控制字符。
 * @param value - 模型给出的文件名主干。
 * @returns 同一个字符串。
 * @throws PatentToolError 空值、含分隔符、`..`、控制字符或首尾空白。
 */
function assertSafeFigureStem(value: string): string {
  if (
    value.length === 0
    || value.trim() !== value
    || value === '.'
    || value === '..'
    || value.includes('/')
    || value.includes('\\')
    || /[\u0000-\u001f]/u.test(value)
  ) {
    throw new PatentToolError(
      'invalid_tool_input',
      `filename 必须是不含路径分隔符、控制字符与首尾空白的文件名主干：${JSON.stringify(value)}`,
      { tool: 'build_pdir_figure_artifact' },
    )
  }
  return value
}

/** 一次构建的体例、输出目录与文件名主干。 */
type BuildTargets = {
  readonly style: ReturnType<typeof resolveDrawingStyle>
  readonly outputDir: string
  readonly filename: string
}

/**
 * 解析体例、输出目录与交付文件名主干。
 * @param input - 已校验的参数与部署依赖。
 * @returns 体例、输出目录与文件名主干。
 * @throws PatentToolError 输出目录越界或文件名主干不合法时。
 */
async function resolveBuildTargets(input: {
  readonly args: BuildPdirFigureArtifactToolInput
  readonly deps: BuildPdirFigureArtifactDeps
  readonly cwd: string
  readonly office: TargetOffice
  readonly typeId: string
  readonly figureNumber: number
  readonly panelSuffix: string | undefined
  readonly caseStyleFile: string | undefined
}): Promise<BuildTargets> {
  let style: ReturnType<typeof resolveDrawingStyle>
  if (input.deps.config === undefined) {
    style = resolveDrawingStyle({ office: input.office, typeId: input.typeId })
  } else {
    style = await resolveConfiguredFigureStyle({
      config: input.deps.config,
      workspaceRoot: input.deps.workspaceRoot,
      office: input.office,
      typeId: input.typeId,
      ...(input.caseStyleFile === undefined ? {} : { caseStyleFile: input.caseStyleFile }),
    })
  }
  const outputDir = input.args.output_dir === undefined
    ? resolveFigureWriteDir(input.deps, input.cwd, input.args.case_id, 'build_pdir_figure_artifact')
    : resolveConfinedPath(input.args.output_dir, input.cwd, '输出目录', message => new PatentToolError(
      'invalid_tool_input',
      message,
      { tool: 'build_pdir_figure_artifact' },
    ))
  return {
    style,
    outputDir,
    filename: assertSafeFigureStem(input.args.filename ?? pdirFigureStem(input.figureNumber, input.panelSuffix)),
  }
}

const CAPABILITY_LEVEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    available: { type: 'boolean', required: true },
    blockers: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: {
            type: 'string',
            required: true,
            enum: [
              'graphviz-layout',
              'mechanical-solver',
              'solver',
              'font-files',
              'approval-provider',
              'signing-config',
              'approval-service',
              'filing-providers',
            ],
          },
          reason: { type: 'string', required: true },
          remedy: { type: 'string', required: true },
        },
      },
    },
  },
} as const

const CAPABILITY_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figureless: { type: 'boolean', required: true },
    figureType: { type: 'string' },
    solvable: { ...CAPABILITY_LEVEL_SCHEMA, required: true },
    formallyBuildable: { ...CAPABILITY_LEVEL_SCHEMA, required: true },
    finalDeliverable: { ...CAPABILITY_LEVEL_SCHEMA, required: true },
  },
} as const

/**
 * 构造 `build_pdir_figure_artifact` 工具。
 * @param deps - 案卷解析、体例、字体与求解端口。
 * @returns 可注册的工具定义。
 */
export function createBuildPdirFigureArtifactTool(
  deps: BuildPdirFigureArtifactDeps = {},
): ToolDefinition {
  return defineTool({
    name: 'build_pdir_figure_artifact',
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', required: true, enum: ['prepare', 'build'] },
              figureId: { type: 'string', required: true },
              figureNumber: { type: 'integer', required: true },
              panelSuffix: { type: 'string', description: '面板后缀（FIG.1A → A）；单图省略' },
              semanticDigest: { type: 'string', required: true },
              ready: { type: 'boolean', required: true },
              missingEvidence: { type: 'array', required: true, items: { type: 'string' } },
              issues: { type: 'array', required: true, items: { type: 'string' } },
              artifactRef: { type: 'string' },
              svgPath: { type: 'string' },
              svgSha256: { type: 'string' },
              inputPath: { type: 'string' },
              geometryPath: { type: 'string' },
              capabilities: CAPABILITY_REPORT_SCHEMA,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', required: true, enum: ['capabilities'] },
              capabilities: { ...CAPABILITY_REPORT_SCHEMA, required: true },
            },
          },
        ],
      },
      render: (_args, value) => {
        if (value.action === 'capabilities') {
          return [{ type: 'text', text: renderFigureCapabilityReport(value.capabilities).join('\n') }]
        }
        return [{
          type: 'text',
          text: [
            value.ready
              ? `PDIR 制品已就绪：图 ${String(value.figureNumber)}（${value.figureId}）`
              : `PDIR 证据未齐：图 ${String(value.figureNumber)} 仍缺 ${String(value.missingEvidence.length)} 项`,
            `semanticDigest：${value.semanticDigest}`,
            ...(value.artifactRef === undefined ? [] : [`artifactRef：${value.artifactRef}`]),
            ...(value.svgPath === undefined ? [] : [`交付 SVG：${value.svgPath}`]),
            ...value.missingEvidence.map(item => `  - 缺证据：${item}`),
            ...value.issues.map(issue => `  - 提示：${issue}`),
            ...(value.capabilities === undefined ? [] : [capabilitySummary(value.capabilities)]),
          ].join('\n'),
        }]
      },
    },
    async execute(
      args,
      exec,
    ): Promise<BuildPdirFigureArtifactToolOutput | BuildPdirFigureArtifactCapabilitiesOutput> {
      const cwd = await callCwd(deps, exec)
      if (args.action === 'capabilities') {
        let typeId: string | undefined
        if (args.figure_input !== undefined) {
          const capabilitiesInput = await readFigureInputJson(
            resolve(cwd, args.figure_input),
            args.figure_input_sha256,
          )
          typeId = resolveFigureInputType(capabilitiesInput)
        }
        return {
          action: 'capabilities',
          capabilities: capabilitiesFor(typeId, deps),
        }
      }
      if (args.figure_input === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          `action="${args.action}" 必须给出 figure_input；只有 action="capabilities" 可以省略（按无图案件检查）`,
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const figureInput = await readFigureInputJson(resolve(cwd, args.figure_input), args.figure_input_sha256)
      const typeId = resolveFigureInputType(figureInput)
      // 投影图型在编译前解析部署默认并写进规范化输入：结果写入 PDIR 载荷随审批绑定，
      // 旧载荷缺 autoCenterlines 时求解器按 false 保持历史行为。
      const resolvedFigureInput = isProjectionDrawingType(typeId) && figureInput['auto_centerlines'] === undefined
        ? {
          ...figureInput,
          auto_centerlines: deps.config?.structureFigureAutoCenterlines ?? true,
        }
        : figureInput
      const figureNumber = figureNumberFromInput(figureInput)
      const panelSuffix = panelSuffixFromInput(figureInput)
      const capabilities = capabilitiesFor(typeId, deps)
      const projectionSources = isProjectionDrawingType(typeId)
        ? await resolveProjectionModelSources(resolvedFigureInput, cwd, 'build_pdir_figure_artifact')
        : { resolvedPaths: [], sources: [] }
      const specification = await readSpecification(args.specification, cwd)
      const caseStyleFile = args.case_style_file === undefined
        ? undefined
        : resolveConfinedPath(args.case_style_file, deps.workspaceRoot ?? cwd, '案级体例文件路径', message => new PatentToolError(
          'invalid_tool_input',
          message,
          { tool: 'build_pdir_figure_artifact' },
        ))
      const prepared = preparePdirFigure({
        caseId: args.case_id as CaseId,
        figureNumber,
        ...(panelSuffix === undefined ? {} : { panelSuffix }),
        figureInput: resolvedFigureInput,
        typeId,
        ...(args.application_type === undefined ? {} : { applicationType: args.application_type }),
        ...(specification === undefined ? {} : { specification }),
        ...(projectionSources.sources.length === 0 ? {} : { modelSources: projectionSources.sources }),
      })
      const missingEvidence = prepared.missing.map(item => item.label)
      const blockingIssues = prepared.issues.filter(issue => issue.severity === 'blocking')
      const issues = prepared.issues.map(issue => issue.message)
      // 求解能力也是可交付性的前提：没有 provider、Graphviz 缺渲染器或机械图未接线时，
      // prepare 若报 ready，审批会签给一个必被 build 拒绝的输入。
      const readiness = pdirSolverReadiness(
        typeId,
        deps.renderLayout !== undefined,
        mechanicalReadyFor(typeId, deps),
      )
      const solverIssues = readiness.reason === undefined ? issues : [...issues, readiness.reason]
      if (args.action === 'prepare') {
        return {
          action: 'prepare',
          figureId: String(prepared.figureId),
          figureNumber,
          ...(panelSuffix === undefined ? {} : { panelSuffix }),
          semanticDigest: prepared.semanticDigest,
          ready: prepared.missing.length === 0 && blockingIssues.length === 0 && readiness.ready,
          missingEvidence,
          issues: solverIssues,
          capabilities,
        }
      }
      if (args.semantic_receipt_ref === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          'action="build" 必须给出 semantic_receipt_ref；先用 action="prepare" 取得 semanticDigest 并完成 figure-semantic 审批',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const approvals = deps.approvals?.()
      if (approvals === undefined) {
        throw new PatentToolError(
          'setup_required',
          '部署未发布 patentFigureCapabilities.approvals；无法校验 figure-semantic receipt',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const caseDir = resolveCase(args.case_id, deps.workRoot, cwd, deps.allowCasePath === true)
      const office = args.office ?? deps.targetOffice ?? 'cnipa'
      const { style, outputDir, filename } = await resolveBuildTargets({
        args, deps, cwd, office, typeId, figureNumber, panelSuffix, caseStyleFile,
      })
      exec.signal.throwIfAborted()
      const store = artifactStore(cwd, deps.workRoot, deps.allowCasePath === true)
      const built = await buildPdirFigureArtifact({
        caseId: args.case_id as CaseId,
        figureNumber,
        ...(panelSuffix === undefined ? {} : { panelSuffix }),
        figureInput: resolvedFigureInput,
        typeId,
        ...(args.application_type === undefined ? {} : { applicationType: args.application_type }),
        caseDir,
        outputDir,
        filename,
        style,
        fontName: style.style.fonts.family,
        ...(resolveFontPt(deps.config?.figureFontMm) === undefined
          ? {}
          : { fontPt: resolveFontPt(deps.config?.figureFontMm) as number }),
        dotEngine: dotEngineFromInput(figureInput),
        fontFiles: deps.fontFiles ?? [],
        receiptRef: args.semantic_receipt_ref,
        approvals,
        store,
        cwd,
        signal: exec.signal,
        ...(deps.renderLayout === undefined ? {} : { renderLayout: deps.renderLayout }),
        ...(mechanicalReadyFor(typeId, deps) && deps.renderStructure !== undefined
          ? { renderStructure: deps.renderStructure }
          : {}),
        ...(specification === undefined ? {} : { specification }),
      })
      return {
        action: 'build',
        figureId: String(built.figureId),
        figureNumber: built.figureNumber,
        ...(panelSuffix === undefined ? {} : { panelSuffix }),
        semanticDigest: built.semanticDigest,
        ready: true,
        missingEvidence: [],
        issues: [...issues, ...built.warnings],
        artifactRef: built.artifactRef,
        svgPath: built.svgPath,
        svgSha256: built.svgSha256,
        inputPath: built.inputPath,
        geometryPath: built.geometryPath,
        capabilities,
      }
    },
  })
}
