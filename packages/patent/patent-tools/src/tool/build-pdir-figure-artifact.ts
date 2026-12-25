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
import { join, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { canonicalJson, lookupCaseRoot, resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import type {
  ApprovalReceiptVerifier,
  CadAdmissionWaiver,
  CadExportFormat,
  CadSourceEvidenceLevel,
  CaseId,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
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
  type CadSourceIntegrity,
  isProjectionDrawingType,
  pdirFigureStem,
  pdirSolverReadiness,
  preparePdirFigure,
  readFigureInputJson,
  resolveFigureInputType,
  specificationSourceRef,
} from '../figure/pdir/artifact-build.ts'
import {
  normalizeStructureEdgePolicy,
  type StructureEdgePolicy,
} from '../figure/structure-edge-policy.ts'
import {
  resolveCadSourceProjection,
  resolveProjectionModelSources,
  type ProjectionModelSources,
} from '../figure/pdir/projection-sources.ts'
import {
  loadLegacyVerifiedCadSource,
  normalizeImmutableCadRef,
} from '../figure/pdir/cad-source-binding.ts'
import type { CadJsonSourceRef, VerifiedCadSource } from '../figure/pdir/cad-source-store.ts'
import {
  bindCadStateFigureInput,
  loadVerifiedCadState,
  resolveCadStateProjection,
  type VerifiedCadState,
} from '../figure/pdir/cad-state-store.ts'
import { evaluateCadSourceGate } from '../figure/pdir/cad-source-gate.ts'
import { loadCadComponentRegistry } from '../figure/pdir/cad-component-registry-store.ts'
import { loadCadBindingTable } from '../figure/pdir/cad-binding-store.ts'
import {
  applyCadMappingResolution,
  loadCadMappingResolution,
} from '../figure/pdir/cad-mapping-resolver.ts'
import { checkCadBindings } from '../figure/cad-binding-checks.ts'
import {
  DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
  type StructureRenderPort,
} from '../figure/freecad-renderer.ts'
import type { SubprocessSpawner } from '../figure/subprocess-render.ts'
import {
  cadAdmissionDisposition,
  evaluateCadAdmission,
  resolveCadAdmissionConfig,
  type CadAdmissionReport,
} from '../figure/cad-admission.ts'
import { verifyAndApplyCadAdmissionWaiver } from '../figure/cad-waiver.ts'
import { precheckCadModels, type CadPrecheckModel } from '../figure/cad-precheck.ts'
import { createLegacyCadByteStore } from '../figure/pdir/cad-binary-cas.ts'
import { loadCadAdmissionWaiver } from '../figure/pdir/cad-waiver-store.ts'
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
  /** 当前 subprocess 服务；CAD 几何预检开启时使用。 */
  readonly subprocess?: () => SubprocessSpawner | undefined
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
  /** 已导入的不可变 CAD 来源清单；给出时投影只读 CAS 模型字节。 */
  readonly cad_source_ref?: SourceContentRef
  /** 指定版本的部件登记引用。 */
  readonly cad_component_registry_ref?: SourceContentRef
  /** 独立解析产生的不可变映射解析快照。 */
  readonly cad_mapping_resolution_ref?: SourceContentRef
  /** 指定版本的派生状态清单引用。 */
  readonly cad_state_ref?: SourceContentRef
  /** 已批准的 CAD 准入豁免记录；必须与豁免 receipt 一同给出。 */
  readonly cad_admission_waiver_ref?: SourceContentRef
  /** 独立 cad-admission-waiver scope 的审批 receipt 引用。 */
  readonly cad_admission_waiver_receipt_ref?: string
  /** 结构/装配线稿轮廓策略；只在 build 应用，prepare 仅校验，缺省保留原投影与几何。 */
  readonly structure_edge_policy?: {
    /** 允许删除的非技术边类别；目前只接受 `seam`。 */
    readonly drop_edge_kinds?: readonly 'seam'[]
  }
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
  /** 轮廓策略启用时，逐视图返回原投影、处理后 SVG 的 CAS 引用与删除统计。 */
  readonly projectionSvgs?: {
    readonly viewName: string
    readonly originalRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'image/svg+xml' }
    readonly processedRef: { readonly ref: string; readonly sha256: string; readonly mediaType: 'image/svg+xml' }
    readonly removed: { readonly kind: 'seam'; readonly count: number }[]
  }[]
  /** 三层能力预检报告；在 prepare 阶段提前暴露可求解、可正式构建与可最终交付。 */
  readonly capabilities?: FigureCapabilityReport
  /** 来源完整性结论；只说明清单与文件可核验，不代表整图检查通过。 */
  readonly sourceIntegrity: CadSourceIntegrity
  /** 来源清单声明的证据水平；未绑定来源时省略。 */
  readonly evidenceLevel?: CadSourceEvidenceLevel
  /** 规范化后的不可变来源清单引用；未绑定来源时省略。 */
  readonly cadSourceRef?: CadJsonSourceRef
  /** 规范化后的不可变部件登记引用；未使用登记时省略。 */
  readonly cadComponentRegistryRef?: CadJsonSourceRef
  /** 规范化后的不可变映射解析快照引用；未使用映射时省略。 */
  readonly cadMappingResolutionRef?: CadJsonSourceRef
  /** CAD 几何准入报告摘要；准入档位关闭或无来源时省略。 */
  readonly cadAdmission?: {
    readonly status: CadAdmissionReport['status']
    readonly rulesVersion: number
    readonly summary: string
    readonly findings: {
      readonly check: string
      readonly severity: string
      readonly message: string
      readonly modelSha256?: string
      readonly waived?: true
      readonly waiverRef?: string
      readonly waiverReceiptRef?: string
    }[]
    readonly assessmentIssues: { readonly code: string; readonly check: string; readonly message: string }[]
  }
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

type CadAdmissionAssessment = {
  readonly report?: CadAdmissionReport
  readonly blocked: boolean
  readonly issues: readonly string[]
  readonly sources: readonly SourceContentRef[]
}

function admissionSummary(report: CadAdmissionReport): NonNullable<BuildPdirFigureArtifactToolOutput['cadAdmission']> {
  return {
    status: report.status,
    rulesVersion: report.rulesVersion,
    summary: report.summary,
    findings: report.findings.map((finding) => {
      const base = {
        check: finding.check,
        severity: finding.severity,
        message: finding.message,
        ...(finding.modelSha256 === undefined ? {} : { modelSha256: finding.modelSha256 }),
      }
      if (finding.waived !== true) return base
      return {
        ...base,
        waived: true as const,
        ...(finding.waiverRef === undefined ? {} : { waiverRef: finding.waiverRef }),
        ...(finding.waiverReceiptRef === undefined ? {} : { waiverReceiptRef: finding.waiverReceiptRef }),
      }
    }),
    assessmentIssues: report.assessmentIssues.map(issue => ({
      code: issue.code,
      check: issue.check,
      message: issue.message,
    })),
  }
}

function formatForMedia(mediaType: SourceContentRef['mediaType']): CadExportFormat {
  if (mediaType === 'model/step') return 'STEP'
  if (mediaType === 'model/iges') return 'IGES'
  return 'BREP'
}

/**
 * 在正式来源绑定路径运行配置启用的几何准入。预检失败在 warning 档保留为缺口，
 * error 档向上拒绝；取消、缺失文件与摘要冲突在任何档位都直接失败。
 */
async function assessCadAdmission(input: {
  readonly deps: BuildPdirFigureArtifactDeps
  readonly caseDir: string
  readonly typeId: string
  readonly source: VerifiedCadSource | undefined
  readonly state: VerifiedCadState | undefined
  readonly currentMappingSha256?: string
  readonly waiver?: {
    readonly record: CadAdmissionWaiver
    readonly ref: SourceContentRef
    readonly receiptRef: string
    readonly approvals: ApprovalReceiptVerifier
    readonly caseId: CaseId
    readonly currentModelSha256: string
  }
}): Promise<CadAdmissionAssessment> {
  const config = resolveCadAdmissionConfig(input.deps.config?.cadAdmission)
  if (config.gate === 'off' || input.source === undefined || !isProjectionDrawingType(input.typeId)) {
    return { blocked: false, issues: [], sources: [] }
  }
  const models: CadPrecheckModel[] = input.state === undefined
    ? input.source.bundle.exportFiles.map(file => ({ source: file.content, format: file.format }))
    : [{ source: input.state.derivedExport, format: formatForMedia(input.state.derivedExport.mediaType) }]
  let geometry: Awaited<ReturnType<typeof precheckCadModels>>['evidence'] = []
  let precheckIssue: string | undefined
  const subprocess = input.deps.subprocess?.()
  if (subprocess === undefined) {
    const message = 'CAD 几何准入无法执行：宿主未挂载 subprocess 服务，缺少 FreeCAD 预检证据'
    if (config.gate === 'error') throw new PatentToolError('setup_required', message, { tool: 'build_pdir_figure_artifact' })
    precheckIssue = message
  } else {
    try {
      const checked = await precheckCadModels({
        store: createLegacyCadByteStore(input.caseDir),
        models,
        outputDir: join(input.caseDir, 'figure-sources'),
        subprocess,
        ...(input.deps.config?.freecadExecutable === undefined
          ? {}
          : { executable: input.deps.config.freecadExecutable }),
        timeoutMs: input.deps.config?.freecadRenderTimeoutMs ?? DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
      })
      geometry = checked.evidence
    } catch (error) {
      if (!(error instanceof PatentToolError)) throw error
      const integrityFailure = error.code === 'tool_aborted'
        || error.code === 'file_conflict'
        || error.code === 'file_not_found'
      if (integrityFailure || config.gate === 'error') throw error
      precheckIssue = `${error.message}（${error.code}）`
    }
  }
  let report: CadAdmissionReport = evaluateCadAdmission({
    purpose: input.typeId === 'mechanical.assembly' ? 'formal-assembly' : 'formal-structure',
    source: input.source,
    geometry,
    config,
  })
  let waiverIssue: string | undefined
  let sources: readonly SourceContentRef[] = []
  if (input.waiver !== undefined) {
    const applied = await verifyAndApplyCadAdmissionWaiver({
      caseDir: input.caseDir,
      caseId: input.waiver.caseId,
      receiptRef: input.waiver.receiptRef,
      approvals: input.waiver.approvals,
      waiver: input.waiver.record,
      report,
      current: {
        scope: input.waiver.record.scope,
        bundleSha256: input.source.bundleRef.sha256,
        modelSha256: input.waiver.currentModelSha256,
        ...(input.currentMappingSha256 === undefined ? {} : { mappingSha256: input.currentMappingSha256 }),
      },
    })
    report = applied.report
    if (applied.applied) {
      const receiptDigest = input.waiver.receiptRef.slice('figure_review@'.length)
      sources = [
        input.waiver.ref,
        { ref: input.waiver.receiptRef, sha256: receiptDigest, mediaType: 'application/json' },
      ]
    } else {
      waiverIssue = `CAD 准入豁免未生效（${applied.invalidReason ?? 'unknown'}）`
    }
  }
  const disposition = cadAdmissionDisposition(report, config.gate)
  const waivedMessages = report.findings
    .filter(finding => finding.waived === true)
    .map(finding => `CAD 几何准入已豁免：${finding.message}（${finding.waiverRef ?? 'waiver'}）`)
  const messages = [
    ...(precheckIssue === undefined ? [] : [precheckIssue]),
    ...(waiverIssue === undefined ? [] : [waiverIssue]),
    ...waivedMessages,
    ...report.findings.filter(finding => finding.waived !== true)
      .map(finding => `CAD 几何准入（${finding.severity}）：${finding.message}`),
    ...report.assessmentIssues.map(issue => `CAD 几何准入未评估（${issue.code}）：${issue.message}`),
  ]
  return {
    report,
    blocked: disposition === 'blocked',
    issues: disposition === 'accepted' ? waivedMessages : messages,
    sources,
  }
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
  '',
  '机械图的 cad_source_ref 使用 `{ ref, sha256, mediaType }` 不可变引用。prepare/build 只离线重读 CAS 清单与原始模型字节，不调用 CAD 提供方，也不读取已被替换的外部 model_path 字节；sourceIntegrity=verified 只表示来源核验完成，不代表几何或整图检查通过。',
  '',
  '结构线稿与装配图可传 structure_edge_policy.drop_edge_kinds=["seam"] 删除模型接缝；策略只允许删除 seam，outline 与 curve 技术边界始终保留。开启后逐视图把原投影与处理后 SVG 写入 CAS，并在结果 projectionSvgs 中返回引用和删除统计；省略策略时保持旧输出逐字节不变。',
].join('\n')

const IMMUTABLE_CAD_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    sha256: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['application/json'], required: true },
  },
} as const

const PROJECTION_SVG_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    sha256: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['image/svg+xml'], required: true },
  },
} as const

const STRUCTURE_EDGE_POLICY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    drop_edge_kinds: {
      type: 'array',
      items: { type: 'string', enum: ['seam'] },
      description: '只允许删除模型接缝 seam；技术轮廓 outline 与曲线 curve 不得删除',
    },
  },
} as const

/** 把工具输入的 snake_case 轮廓策略转换为内部策略并校验取值域。 */
function toolStructureEdgePolicy(value: NonNullable<BuildPdirFigureArtifactToolInput['structure_edge_policy']>): StructureEdgePolicy | undefined {
  const raw = value as Readonly<Record<string, unknown>>
  const extra = Object.keys(raw).filter(key => key !== 'drop_edge_kinds')
  if (extra.length > 0) {
    throw new PatentToolError('invalid_tool_input', `structure_edge_policy 不支持字段：${extra.join('、')}`, {
      tool: 'build_pdir_figure_artifact',
    })
  }
  try {
    const normalized = normalizeStructureEdgePolicy(
      raw['drop_edge_kinds'] === undefined ? {} : { dropEdgeKinds: raw['drop_edge_kinds'] },
    )
    return normalized.dropEdgeKinds === undefined ? undefined : normalized
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', `structure_edge_policy 无效：${errorMessage(error)}`, {
      tool: 'build_pdir_figure_artifact',
    })
  }
}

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
  cad_source_ref: {
    ...IMMUTABLE_CAD_REF_SCHEMA,
    description: '不可变 cad_source_bundle 引用；prepare/build 只离线重读 CAS 字节，不调用 CAD 提供方',
  },
  cad_component_registry_ref: {
    ...IMMUTABLE_CAD_REF_SCHEMA,
    description: '指定版本的不可变 cad_component_registry 引用',
  },
  cad_mapping_resolution_ref: {
    ...IMMUTABLE_CAD_REF_SCHEMA,
    description: '独立解析产生的不可变 cad_mapping_resolution 快照引用',
  },
  cad_state_ref: {
    ...IMMUTABLE_CAD_REF_SCHEMA,
    description: '指定版本的不可变 cad_state_manifest 引用',
  },
  cad_admission_waiver_ref: {
    ...IMMUTABLE_CAD_REF_SCHEMA,
    description: '已批准的 cad_admission_waiver 记录；只与 CAD 几何准入 error/warning 门禁一同使用',
  },
  cad_admission_waiver_receipt_ref: {
    type: 'string',
    description: '独立 cad-admission-waiver scope 的 figure_review@<64 位摘要>；必须与豁免记录引用成对给出',
  },
  structure_edge_policy: {
    ...STRUCTURE_EDGE_POLICY_SCHEMA,
    description: '结构线稿或装配图 build 时应用的轮廓策略；提供后原投影与处理后 SVG 入 CAS。缺省保持旧输出',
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
              projectionSvgs: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    viewName: { type: 'string', required: true },
                    originalRef: { ...PROJECTION_SVG_REF_SCHEMA, required: true },
                    processedRef: { ...PROJECTION_SVG_REF_SCHEMA, required: true },
                    removed: {
                      type: 'array',
                      required: true,
                      items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                          kind: { type: 'string', enum: ['seam'], required: true },
                          count: { type: 'integer', required: true },
                        },
                      },
                    },
                  },
                },
              },
              capabilities: CAPABILITY_REPORT_SCHEMA,
              sourceIntegrity: {
                type: 'string',
                enum: ['verified', 'not_assessed', 'failed'],
                required: true,
              },
              evidenceLevel: {
                type: 'string',
                enum: ['authored', 'export-only', 'reference-only'],
              },
              cadSourceRef: IMMUTABLE_CAD_REF_SCHEMA,
              cadComponentRegistryRef: IMMUTABLE_CAD_REF_SCHEMA,
              cadMappingResolutionRef: IMMUTABLE_CAD_REF_SCHEMA,
              cadAdmission: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  status: {
                    type: 'string',
                    required: true,
                    enum: ['passed', 'failed', 'not_assessed', 'not_applicable'],
                  },
                  rulesVersion: { type: 'integer', required: true },
                  summary: { type: 'string', required: true },
                  findings: {
                    type: 'array',
                    required: true,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        check: { type: 'string', required: true },
                        severity: { type: 'string', required: true },
                        message: { type: 'string', required: true },
                        modelSha256: { type: 'string' },
                        waived: { type: 'boolean', enum: [true] },
                        waiverRef: { type: 'string' },
                        waiverReceiptRef: { type: 'string' },
                      },
                    },
                  },
                  assessmentIssues: {
                    type: 'array',
                    required: true,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        code: { type: 'string', required: true },
                        check: { type: 'string', required: true },
                        message: { type: 'string', required: true },
                      },
                    },
                  },
                },
              },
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
            ...(value.evidenceLevel === undefined ? [] : [`来源证据水平：${value.evidenceLevel}`]),
            ...(value.projectionSvgs ?? []).map(view =>
              `轮廓处理 ${view.viewName}：删除 ${view.removed.map(item => `${item.kind}×${String(item.count)}`).join('、') || '无'}；原投影 ${view.originalRef.ref}；处理后 ${view.processedRef.ref}`),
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
      if (args.structure_edge_policy !== undefined && !isProjectionDrawingType(typeId)) {
        throw new PatentToolError(
          'invalid_tool_input',
          'structure_edge_policy 只适用于 mechanical.structure 或 mechanical.assembly',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const structureEdgePolicy = args.structure_edge_policy === undefined
        ? undefined
        : toolStructureEdgePolicy(args.structure_edge_policy)
      const requestedSourceRef = args.cad_source_ref === undefined
        ? undefined
        : normalizeImmutableCadRef(args.cad_source_ref, 'cad_source_bundle', 'build_pdir_figure_artifact')
      const requestedRegistryRef = args.cad_component_registry_ref === undefined
        ? undefined
        : normalizeImmutableCadRef(args.cad_component_registry_ref, 'cad_component_registry', 'build_pdir_figure_artifact')
      const requestedResolutionRef = args.cad_mapping_resolution_ref === undefined
        ? undefined
        : normalizeImmutableCadRef(args.cad_mapping_resolution_ref, 'cad_mapping_resolution', 'build_pdir_figure_artifact')
      const requestedStateRef = args.cad_state_ref === undefined
        ? undefined
        : normalizeImmutableCadRef(args.cad_state_ref, 'cad_state_manifest', 'build_pdir_figure_artifact')
      const requestedWaiverRef = args.cad_admission_waiver_ref === undefined
        ? undefined
        : normalizeImmutableCadRef(args.cad_admission_waiver_ref, 'cad_admission_waiver', 'build_pdir_figure_artifact')
      const requestedWaiverReceiptRef = args.cad_admission_waiver_receipt_ref
      if ((requestedWaiverRef === undefined) !== (requestedWaiverReceiptRef === undefined)) {
        throw new PatentToolError(
          'invalid_tool_input',
          'cad_admission_waiver_ref 与 cad_admission_waiver_receipt_ref 必须成对给出',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      if (requestedWaiverReceiptRef !== undefined && !/^figure_review@[0-9a-f]{64}$/u.test(requestedWaiverReceiptRef)) {
        throw new PatentToolError(
          'invalid_tool_input',
          'cad_admission_waiver_receipt_ref 必须是 figure_review@<64 位摘要>',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const hasRequestedCadRef = requestedSourceRef !== undefined
        || requestedRegistryRef !== undefined
        || requestedResolutionRef !== undefined
        || requestedStateRef !== undefined
        || requestedWaiverRef !== undefined
      if (hasRequestedCadRef && !isProjectionDrawingType(typeId)) {
        throw new PatentToolError(
          'invalid_tool_input',
          'CAD 来源引用只适用于 mechanical.structure 或 mechanical.assembly',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      if (requestedRegistryRef !== undefined && requestedResolutionRef === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          'cad_component_registry_ref 必须与 cad_mapping_resolution_ref 一同使用；单独登记版本不能证明 callout 到部件的对应关系',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const hasCadBinding = requestedSourceRef !== undefined
        || requestedRegistryRef !== undefined
        || requestedResolutionRef !== undefined
        || requestedStateRef !== undefined
        || requestedWaiverRef !== undefined
      const sourceCaseDir = !hasCadBinding
        ? undefined
        : resolveCase(args.case_id, deps.workRoot, cwd, deps.allowCasePath === true)
      const cadScope = { scopeType: 'case' as const, caseId: args.case_id }
      const loadedResolution = requestedResolutionRef === undefined || sourceCaseDir === undefined
        ? undefined
        : await loadCadMappingResolution(sourceCaseDir, cadScope, requestedResolutionRef)
      const loadedState = requestedStateRef === undefined || sourceCaseDir === undefined
        ? undefined
        : await loadVerifiedCadState({ caseDir: sourceCaseDir, scope: cadScope, ref: requestedStateRef })
      const loadedWaiver = requestedWaiverRef === undefined || sourceCaseDir === undefined
        ? undefined
        : await loadCadAdmissionWaiver({ caseDir: sourceCaseDir, scope: cadScope, ref: requestedWaiverRef })
      if (loadedState !== undefined && requestedSourceRef !== undefined
        && canonicalJson(requestedSourceRef) !== canonicalJson(loadedState.manifest.parentBundle)) {
        throw new PatentToolError('file_conflict', 'cad_source_ref 与派生状态清单绑定的父来源版本不一致', { tool: 'build_pdir_figure_artifact' })
      }
      if (loadedResolution !== undefined) {
        if (requestedSourceRef !== undefined && canonicalJson(requestedSourceRef) !== canonicalJson(loadedResolution.resolution.bundle)) {
          throw new PatentToolError('file_conflict', 'cad_source_ref 与映射解析快照绑定的来源版本不一致', { tool: 'build_pdir_figure_artifact' })
        }
        if (
          requestedRegistryRef !== undefined
          && canonicalJson(requestedRegistryRef) !== canonicalJson(loadedResolution.resolution.componentRegistry)
        ) {
          throw new PatentToolError('file_conflict', 'cad_component_registry_ref 与映射解析快照绑定的登记版本不一致', { tool: 'build_pdir_figure_artifact' })
        }
      }
      const effectiveSourceRef = requestedSourceRef ?? loadedResolution?.resolution.bundle ?? loadedState?.manifest.parentBundle
      const effectiveRegistryRef = requestedRegistryRef ?? loadedResolution?.resolution.componentRegistry
      const verifiedCadSource = effectiveSourceRef === undefined || sourceCaseDir === undefined
        ? undefined
        : await loadLegacyVerifiedCadSource(sourceCaseDir, cadScope, effectiveSourceRef, 'build_pdir_figure_artifact')
      const loadedRegistry = effectiveRegistryRef === undefined || sourceCaseDir === undefined
        ? undefined
        : await loadCadComponentRegistry(sourceCaseDir, cadScope, effectiveRegistryRef)
      let loadedBinding: Awaited<ReturnType<typeof loadCadBindingTable>> | undefined
      if (loadedResolution !== undefined && sourceCaseDir !== undefined) {
        loadedBinding = await loadCadBindingTable(sourceCaseDir, cadScope, loadedResolution.resolution.bindingTable)
        if (loadedRegistry === undefined || loadedBinding.registry.ref.ref !== loadedRegistry.ref.ref
          || loadedBinding.table.componentRegistry.ref !== loadedRegistry.ref.ref) {
          throw new PatentToolError('file_conflict', '映射解析快照、映射表与部件登记版本互不一致', { tool: 'build_pdir_figure_artifact' })
        }
      }
      // 投影图型在编译前解析部署默认并写进规范化输入：结果写入 PDIR 载荷随审批绑定，
      // 旧载荷缺 autoCenterlines 时求解器按 false 保持历史行为。
      let resolvedFigureInput = isProjectionDrawingType(typeId) && figureInput['auto_centerlines'] === undefined
        ? {
          ...figureInput,
          auto_centerlines: deps.config?.structureFigureAutoCenterlines ?? true,
        }
        : figureInput
      let anchorCandidatesByCallout: ReturnType<typeof applyCadMappingResolution>['anchorCandidatesByCallout'] | undefined
      if (loadedResolution !== undefined && loadedRegistry !== undefined) {
        const mapped = applyCadMappingResolution(
          resolvedFigureInput,
          loadedResolution.resolution,
          loadedRegistry.registry,
        )
        resolvedFigureInput = mapped.figureInput
        anchorCandidatesByCallout = mapped.anchorCandidatesByCallout
      }
      if (loadedState !== undefined) {
        if (verifiedCadSource === undefined
          || canonicalJson(loadedState.manifest.parentBundle) !== canonicalJson(verifiedCadSource.bundleRef)) {
          throw new PatentToolError('file_conflict', '派生状态的父来源与离线核验的 CAD 来源不一致', { tool: 'build_pdir_figure_artifact' })
        }
        resolvedFigureInput = bindCadStateFigureInput(resolvedFigureInput, loadedState)
      }
      const compileNumerals = loadedResolution?.resolution.numerals
      const additionalSources = loadedResolution === undefined || loadedBinding === undefined || loadedRegistry === undefined
        ? []
        : [loadedRegistry.ref, loadedBinding.ref, loadedResolution.ref]
      if (loadedWaiver !== undefined) {
        const admissionConfig = resolveCadAdmissionConfig(deps.config?.cadAdmission)
        if (admissionConfig.gate === 'off') {
          throw new PatentToolError(
            'invalid_tool_input',
            '提供 CAD 准入豁免时，Config.cadAdmission.gate 必须为 warning 或 error',
            { tool: 'build_pdir_figure_artifact' },
          )
        }
        if (verifiedCadSource === undefined) {
          throw new PatentToolError(
            'invalid_tool_input',
            'CAD 准入豁免必须绑定一个已核验的 cad_source_ref 或其状态父来源',
            { tool: 'build_pdir_figure_artifact' },
          )
        }
      }
      const admissionApprovals = loadedWaiver === undefined ? undefined : deps.approvals?.()
      if (loadedWaiver !== undefined && admissionApprovals === undefined) {
        throw new PatentToolError(
          'setup_required',
          '部署未发布 patentFigureCapabilities.approvals；无法校验 cad-admission-waiver receipt',
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      const admittedModels = loadedState !== undefined
        ? [loadedState.derivedExport.sha256]
        : verifiedCadSource?.exportFiles.map(file => file.source.sha256) ?? []
      const targetModelSha256 = loadedWaiver?.target.modelSha256
      const currentModelSha256 = targetModelSha256 !== undefined && admittedModels.includes(targetModelSha256)
        ? targetModelSha256
        : admittedModels[0]
      const cadAdmission = await assessCadAdmission({
        deps,
        caseDir: sourceCaseDir ?? cwd,
        typeId,
        source: verifiedCadSource,
        state: loadedState,
        ...(loadedResolution === undefined ? {} : { currentMappingSha256: loadedResolution.ref.sha256 }),
        ...(loadedWaiver === undefined || requestedWaiverRef === undefined || requestedWaiverReceiptRef === undefined
          || admissionApprovals === undefined || currentModelSha256 === undefined
          ? {}
          : {
            waiver: {
              record: loadedWaiver,
              ref: requestedWaiverRef,
              receiptRef: requestedWaiverReceiptRef,
              approvals: admissionApprovals,
              caseId: args.case_id as CaseId,
              currentModelSha256,
            },
          }),
      })
      const effectiveAdditionalSources = [...additionalSources, ...cadAdmission.sources]
      const figureNumber = figureNumberFromInput(resolvedFigureInput)
      const panelSuffix = panelSuffixFromInput(resolvedFigureInput)
      const capabilities = capabilitiesFor(typeId, deps)
      let projectionSources: ProjectionModelSources
      if (isProjectionDrawingType(typeId)) {
        if (loadedState !== undefined) {
          projectionSources = resolveCadStateProjection(loadedState, resolvedFigureInput, 'build_pdir_figure_artifact')
        } else if (verifiedCadSource === undefined) {
          projectionSources = await resolveProjectionModelSources(resolvedFigureInput, cwd, 'build_pdir_figure_artifact')
        } else {
          projectionSources = resolveCadSourceProjection(verifiedCadSource, resolvedFigureInput, 'build_pdir_figure_artifact')
        }
      } else {
        projectionSources = { resolvedPaths: [], sources: [] }
      }
      const specification = await readSpecification(args.specification, cwd)
      const caseStyleFile = args.case_style_file === undefined
        ? undefined
        : resolveConfinedPath(args.case_style_file, deps.workspaceRoot ?? cwd, '案级体例文件路径', message => new PatentToolError(
          'invalid_tool_input',
          message,
          { tool: 'build_pdir_figure_artifact' },
        ))
      let projectionSourceFields: {
        readonly modelSources?: readonly SourceContentRef[]
        readonly verifiedCadSource?: VerifiedCadSource
        readonly resolvedModelPaths?: readonly string[]
      } = {}
      if (verifiedCadSource !== undefined) {
        projectionSourceFields = {
          verifiedCadSource,
          resolvedModelPaths: projectionSources.resolvedPaths,
        }
      } else if (projectionSources.sources.length > 0) {
        projectionSourceFields = { modelSources: projectionSources.sources }
      }
      const prepared = preparePdirFigure({
        caseId: args.case_id as CaseId,
        figureNumber,
        ...(panelSuffix === undefined ? {} : { panelSuffix }),
        figureInput: resolvedFigureInput,
        typeId,
        ...(args.application_type === undefined ? {} : { applicationType: args.application_type }),
        ...(specification === undefined ? {} : { specification }),
        ...projectionSourceFields,
        ...(loadedState === undefined ? {} : { verifiedCadState: loadedState }),
        ...(loadedRegistry === undefined ? {} : { componentRegistry: loadedRegistry.registry }),
        ...(compileNumerals === undefined ? {} : { numerals: compileNumerals }),
        ...(effectiveAdditionalSources.length === 0 ? {} : { additionalSources: effectiveAdditionalSources }),
        ...(anchorCandidatesByCallout === undefined ? {} : { anchorCandidatesByCallout }),
      })
      const missingEvidence = prepared.missing.map(item => item.label)
      const blockingIssues = prepared.issues.filter(issue => issue.severity === 'blocking')
      let cadBindingCheck: ReturnType<typeof checkCadBindings> | undefined
      if (loadedResolution !== undefined) {
        cadBindingCheck = checkCadBindings({
          figureNumber,
          ...(loadedBinding === undefined ? {} : { table: loadedBinding.table }),
          resolution: loadedResolution.resolution,
          components: prepared.pdir.document.components.map(component => ({
            componentId: String(component.id),
            ...(component.numeral === undefined ? {} : { numeral: component.numeral }),
            name: component.name,
          })),
          requiredComponentIds: prepared.pdir.figures
            .find(figure => figure.id === prepared.figureId)?.components.map(String) ?? [],
        })
      }
      const cadBindingIssues = cadBindingCheck?.findings.map(item =>
        `CAD 映射核对（${item.check}/${item.severity}）：${item.message}`) ?? []
      const blockingCadBindings = cadBindingCheck?.findings.filter(item => item.severity === 'blocking') ?? []
      const gateFindings = evaluateCadSourceGate({
        gate: deps.config?.cadSourceGate ?? 'off',
        sourceIntegrity: prepared.sourceIntegrity,
        ...(prepared.evidenceLevel === undefined ? {} : { evidenceLevel: prepared.evidenceLevel }),
        ...(verifiedCadSource === undefined ? {} : { limitations: verifiedCadSource.bundle.limitations }),
      })
      const blockingGate = gateFindings.filter(finding => finding.severity === 'blocking')
      const issues = [
        ...prepared.issues.map(issue => issue.message),
        ...gateFindings.map(finding => finding.message),
        ...cadBindingIssues,
        ...cadAdmission.issues,
      ]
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
          ready: prepared.missing.length === 0
            && blockingIssues.length === 0
            && blockingGate.length === 0
            && blockingCadBindings.length === 0
            && !cadAdmission.blocked
            && readiness.ready,
          missingEvidence,
          issues: solverIssues,
          capabilities,
          sourceIntegrity: prepared.sourceIntegrity,
          ...(prepared.evidenceLevel === undefined ? {} : { evidenceLevel: prepared.evidenceLevel }),
          ...(prepared.cadSourceRef === undefined ? {} : { cadSourceRef: prepared.cadSourceRef }),
          ...(prepared.cadStateRef === undefined ? {} : { cadStateRef: prepared.cadStateRef }),
          ...(prepared.cadStateType === undefined ? {} : { cadStateType: prepared.cadStateType }),
          ...(loadedRegistry === undefined ? {} : { cadComponentRegistryRef: loadedRegistry.ref }),
          ...(loadedResolution === undefined ? {} : { cadMappingResolutionRef: loadedResolution.ref }),
          ...(cadAdmission.report === undefined ? {} : { cadAdmission: admissionSummary(cadAdmission.report) }),
        }
      }
      if (cadAdmission.blocked) {
        throw new PatentToolError(
          'figure_evidence_rejected',
          `CAD 几何准入阻断正式构建：${cadAdmission.issues.join('；')}`,
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      if (blockingGate.length > 0) {
        throw new PatentToolError(
          'invalid_tool_input',
          `CAD 来源门禁阻断正式构建（${deps.config?.cadSourceGate ?? 'off'}）：${blockingGate.map(finding => finding.message).join('；')}`,
          { tool: 'build_pdir_figure_artifact' },
        )
      }
      if (blockingCadBindings.length > 0) {
        throw new PatentToolError(
          'invalid_tool_input',
          `CAD 映射核对阻断正式构建：${blockingCadBindings.map(item => item.message).join('；')}`,
          { tool: 'build_pdir_figure_artifact' },
        )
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
      const caseDir = sourceCaseDir ?? resolveCase(args.case_id, deps.workRoot, cwd, deps.allowCasePath === true)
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
        ...(verifiedCadSource === undefined
          ? {}
          : { verifiedCadSource, resolvedModelPaths: projectionSources.resolvedPaths }),
        ...(loadedState === undefined ? {} : { verifiedCadState: loadedState }),
        ...(loadedRegistry === undefined ? {} : { componentRegistry: loadedRegistry.registry }),
        ...(compileNumerals === undefined ? {} : { numerals: compileNumerals }),
        ...(effectiveAdditionalSources.length === 0 ? {} : { additionalSources: effectiveAdditionalSources }),
        ...(anchorCandidatesByCallout === undefined ? {} : { anchorCandidatesByCallout }),
        ...(structureEdgePolicy === undefined ? {} : { structureEdgePolicy }),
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
        sourceIntegrity: built.sourceIntegrity,
        ...(built.evidenceLevel === undefined ? {} : { evidenceLevel: built.evidenceLevel }),
        ...(built.cadSourceRef === undefined ? {} : { cadSourceRef: built.cadSourceRef }),
        ...(built.cadStateRef === undefined ? {} : { cadStateRef: built.cadStateRef }),
        ...(built.cadStateType === undefined ? {} : { cadStateType: built.cadStateType }),
        ...(loadedRegistry === undefined ? {} : { cadComponentRegistryRef: loadedRegistry.ref }),
        ...(loadedResolution === undefined ? {} : { cadMappingResolutionRef: loadedResolution.ref }),
        ...(cadAdmission.report === undefined ? {} : { cadAdmission: admissionSummary(cadAdmission.report) }),
        ...(built.projectionSvgs === undefined
          ? {}
          : {
            projectionSvgs: built.projectionSvgs.map(view => ({
              viewName: view.viewName,
              originalRef: {
                ref: view.originalRef.ref,
                sha256: view.originalRef.sha256,
                mediaType: 'image/svg+xml' as const,
              },
              processedRef: {
                ref: view.processedRef.ref,
                sha256: view.processedRef.sha256,
                mediaType: 'image/svg+xml' as const,
              },
              removed: view.removed.map(item => ({ kind: item.kind, count: item.count })),
            })),
          }),
      }
    },
  })
}
