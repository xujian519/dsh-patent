/**
 * 附图能力预检：按请求的图型分开报告可求解、可正式构建和可最终交付，
 * 每项阻塞给出具体补救。
 *
 * 预检只读取部署能力布尔事实（求解器、Graphviz 布局端口、实际字体文件数量、
 * 审批提供方、签发配置是否已配置、审批服务、成文能力提供方），不读取也不输出
 * 密钥值。无图案件不要求求解器、字体或 CAD。
 * @module @deepseek-ai/dsh-patent-tools/figure/capability-preflight
 */

import type { DrawingTypeId } from '@deepseek-ai/dsh-patent-core'
import { layoutProviderFor } from './solver/providers/index.ts'
import { graphvizLayoutSourceFor } from './solver/providers/graphviz.ts'

/** 能力阻塞的稳定标识。 */
export type FigureCapabilityBlockerId =
  | 'graphviz-layout'
  | 'mechanical-solver'
  | 'solver'
  | 'font-files'
  | 'approval-provider'
  | 'signing-config'
  | 'approval-service'
  | 'filing-providers'

/** 一条能力阻塞：原因与可执行的补救。 */
export type FigureCapabilityBlocker = {
  /** 稳定标识，供调用方分支与展示。 */
  readonly id: FigureCapabilityBlockerId
  /** 阻塞原因（含缺失的配置键名，不含配置值）。 */
  readonly reason: string
  /** 具体补救步骤。 */
  readonly remedy: string
}

/** 单个能力层次的状态。 */
export type FigureCapabilityLevel = {
  /** 该层次的所有前置是否满足。 */
  readonly available: boolean
  /** 未满足的前置；可用时为空数组。 */
  readonly blockers: FigureCapabilityBlocker[]
}

/** 一次请求的三层能力预检报告。 */
export type FigureCapabilityReport = {
  /** 请求为无图案件时为 true，此时不检查求解器、字体或 CAD。 */
  readonly figureless: boolean
  /** 请求的规范图型 id；无图案件省略。 */
  readonly figureType?: string
  /** 当前部署能否为该图型求解 PDIR-G。 */
  readonly solvable: FigureCapabilityLevel
  /** 当前部署能否产出可正式交付的 PDIR v2 制品。 */
  readonly formallyBuildable: FigureCapabilityLevel
  /** 当前部署能否继续走到正式成文交付。 */
  readonly finalDeliverable: FigureCapabilityLevel
}

/** 预检读取的部署能力事实；不携带任何密钥值。 */
export type FigureDeploymentCapability = {
  /** 是否发布了语义审批校验能力（`patentFigureCapabilities.approvals`）。 */
  readonly approvalVerifier: boolean
  /** 是否发布了正式成文所需的完整能力提供方集合。 */
  readonly filingProviders: boolean
  /** 是否配置了 `Config.figureApprovalIssuer`。 */
  readonly signingIssuer: boolean
  /** 是否配置了 `Config.figureApprovalKey`；只报告是否配置，不读取值。 */
  readonly signingKey: boolean
  /** 是否挂载了宿主审批服务，供 `record_figure_review` 取得人工审批。 */
  readonly approvalService: boolean
}

/** 能力预检的输入。 */
export type FigureCapabilityRequest = {
  /** 规范图型 id；省略表示无图案件。 */
  readonly typeId?: DrawingTypeId
  /** 部署是否注入了 Graphviz JSON 布局渲染器。 */
  readonly renderLayoutAvailable: boolean
  /** 部署是否为机械投影图型启用了 FreeCAD 渲染端口。 */
  readonly freecadRenderAvailable?: boolean
  /** 部署记录的实际字体文件数量。 */
  readonly fontFileCount: number
  readonly deployment: FigureDeploymentCapability
}

/** 没有求解器的机械图型；单独给出机械求解接线补救。 */
const MECHANICAL_SOLVERLESS: readonly DrawingTypeId[] = ['mechanical.structure', 'mechanical.assembly']

/** 构造一层能力状态：阻塞为空即可用。 */
function level(blockers: FigureCapabilityBlocker[]): FigureCapabilityLevel {
  return { available: blockers.length === 0, blockers }
}

/** 求解阶段对请求图型的阻塞。 */
function solverBlockers(
  typeId: DrawingTypeId,
  renderLayoutAvailable: boolean,
  freecadRenderAvailable: boolean,
): FigureCapabilityBlocker[] {
  if (layoutProviderFor(typeId) !== undefined) return []
  if (graphvizLayoutSourceFor(typeId) !== undefined) {
    if (renderLayoutAvailable) return []
    return [{
      id: 'graphviz-layout',
      reason: `图型 ${typeId} 需要 Graphviz JSON 布局渲染器，当前部署未接线`,
      remedy: '在宿主 wiring 中注入 Graphviz 布局渲染器（renderLayout：viz WASM 或 dot CLI），或改用内置直绘图型',
    }]
  }
  if (MECHANICAL_SOLVERLESS.includes(typeId)) {
    if (freecadRenderAvailable) return []
    return [{
      id: 'mechanical-solver',
      reason: `图型 ${typeId} 的机械求解尚未接线，当前不会调用 CAD；需要启用对应部署开关并接入 FreeCAD 投影端口`,
      remedy: '安装 FreeCAD 1.1+ 并在宿主配置启用 Config.mechanicalStructureEnabled / mechanicalAssemblyEnabled，同时挂载 subprocess 以完成机械求解接线（FreeCAD 投影回写 PDIR-G）',
    }]
  }
  return [{
    id: 'solver',
    reason: `图型 ${typeId} 没有 PDIR 求解器；原始 DOT 与内置模板不支持正式 artifact`,
    remedy: '改用已接线的 PDIR 图型（mechanical.section、electrical.circuit、software.flow 等）',
  }]
}

/** 字体文件阻塞。 */
function fontBlocker(fontFileCount: number): FigureCapabilityBlocker[] {
  if (fontFileCount > 0) return []
  return [{
    id: 'font-files',
    reason: '未记录实际字体文件摘要（Config.figureFontFiles），正式制品的可复现性检查将为未评估',
    remedy: '在部署配置 Config.figureFontFiles 中列出实际使用的字体文件路径，由插件加载期计算摘要',
  }]
}

/** 语义审批提供方阻塞。 */
function approvalProviderBlocker(deployment: FigureDeploymentCapability): FigureCapabilityBlocker[] {
  if (deployment.approvalVerifier) return []
  return [{
    id: 'approval-provider',
    reason: '部署未发布 patentFigureCapabilities.approvals，无法校验 figure-semantic 审批 receipt',
    remedy: '在 patent-tools 配置 provideFigureCapabilities: true，并确保 patent-tools 与 patent-filing 位于同一 isolate 领域',
  }]
}

/** 签发配置阻塞；只点名缺失的配置键，不读取或回显密钥值。 */
function signingBlocker(deployment: FigureDeploymentCapability): FigureCapabilityBlocker[] {
  const missing = [
    ...(deployment.signingIssuer ? [] : ['Config.figureApprovalIssuer']),
    ...(deployment.signingKey ? [] : ['Config.figureApprovalKey']),
  ]
  if (missing.length === 0) return []
  return [{
    id: 'signing-config',
    reason: `缺少审批签发配置（${missing.join('、')} 未配置），无法签发或信任审批 receipt`,
    remedy: '配置 Config.figureApprovalIssuer，并从模型不可读的部署环境注入 Config.figureApprovalKey（环境变量或工作区外配置，切勿写入案卷）',
  }]
}

/** 审批服务阻塞。 */
function approvalServiceBlocker(deployment: FigureDeploymentCapability): FigureCapabilityBlocker[] {
  if (deployment.approvalService) return []
  return [{
    id: 'approval-service',
    reason: '部署未挂载审批服务，record_figure_review 无法取得人工审批并签发 receipt',
    remedy: '挂载宿主 approval 服务（@deepseek-ai/dsh-user-approval 等）后再签发审批',
  }]
}

/** 正式成文完整提供方阻塞。 */
function filingProvidersBlocker(deployment: FigureDeploymentCapability): FigureCapabilityBlocker[] {
  if (deployment.filingProviders) return []
  return [{
    id: 'filing-providers',
    reason: '部署未完整发布正式成文所需能力提供方（verification/artifacts/approvals/deliveries/caseChecks/filingPreflight/filingReview）',
    remedy: '在 patent-tools 配置 provideFigureCapabilities: true，并确保 patent-tools 与 patent-filing 位于同一 isolate 领域',
  }]
}

/**
 * 为一次请求报告可求解、可正式构建和可最终交付三层能力。
 *
 * 无图案件跳过求解器与字体要求；可最终交付仍要求正式成文与签认所需的服务配置。
 * 预检不接收签认 receipt，缺少 receipt 不会被误报为服务未配置。
 * @param request - 请求图型、布局端口、实际字体数量与部署能力事实。
 * @returns 三层能力状态与逐项阻塞补救。
 */
export function reportFigureCapabilities(request: FigureCapabilityRequest): FigureCapabilityReport {
  const figureless = request.typeId === undefined
  if (figureless) {
    const deliveryBlockers = [
      ...approvalProviderBlocker(request.deployment),
      ...filingProvidersBlocker(request.deployment),
      ...signingBlocker(request.deployment),
      ...approvalServiceBlocker(request.deployment),
    ]
    return {
      figureless: true,
      solvable: level([]),
      formallyBuildable: level([]),
      finalDeliverable: level(deliveryBlockers),
    }
  }
  const solvers = solverBlockers(
    request.typeId,
    request.renderLayoutAvailable,
    request.freecadRenderAvailable === true,
  )
  const formalBlockers = [
    ...solvers,
    ...fontBlocker(request.fontFileCount),
    ...approvalProviderBlocker(request.deployment),
    ...signingBlocker(request.deployment),
    ...approvalServiceBlocker(request.deployment),
  ]
  const deliveryBlockers = [...formalBlockers, ...filingProvidersBlocker(request.deployment)]
  return {
    figureless: false,
    figureType: request.typeId,
    solvable: level(solvers),
    formallyBuildable: level(formalBlockers),
    finalDeliverable: level(deliveryBlockers),
  }
}

/**
 * 把能力报告渲染成模型可读的文本行。
 * @param report - 能力预检报告。
 * @returns 分层的文本行；阻塞逐项列出原因与补救。
 */
export function renderFigureCapabilityReport(report: FigureCapabilityReport): string[] {
  const subject = report.figureless ? '无图案件' : `图型 ${report.figureType ?? '未知'}`
  const stage = (label: string, current: FigureCapabilityLevel): string[] => [
    `- ${label}：${current.available ? '可用' : '不可用'}`,
    ...current.blockers.flatMap(blocker => [
      `  - [${blocker.id}] ${blocker.reason}`,
      `    补救：${blocker.remedy}`,
    ]),
  ]
  return [
    `能力预检（${subject}）：`,
    ...stage('可求解', report.solvable),
    ...stage('可正式构建', report.formallyBuildable),
    ...stage('可最终交付', report.finalDeliverable),
  ]
}
