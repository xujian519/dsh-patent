/**
 * 附图工具注册共用的渲染预算、法域、字体与部署能力解析。
 * @module @deepseek-ai/dsh-patent-tools/wiring/figure-support
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CaseToolProducer, CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { FigureCapabilityProviders } from '@deepseek-ai/dsh-patent-core'
import { resolveApprovalSignerSettings } from '@deepseek-ai/dsh-patent-core'
import { PATENT_FIGURE_CAPABILITIES_SERVICE } from '@deepseek-ai/dsh-patent-capabilities'
import { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from '../figure/graphviz-renderer.ts'
import { DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS } from '../figure/inkscape-renderer.ts'
import { PatentToolError } from '../error.ts'
import { resolveManagedToolScope } from '../managed-scope.ts'
import { parseVerifyFigureRequest } from '../managed-declarations.ts'
import type { FigureTargetOffice, TargetOffice } from '../figure/office-profile.ts'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS } from '../figure/freecad-renderer.ts'
import { DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS } from '../figure/cad-base-drawing-adapter-runtime.ts'
import type { FigureDeploymentCapability } from '../figure/capability-preflight.ts'
import type { Config } from '../config.ts'
import { PatentToolWiring } from './types.ts'

/**
 * 解析附图渲染预算：Config 覆盖优先，缺省取渲染器模块导出的默认值（默认值的唯一真源）。
 * @param config - 插件配置。
 * @returns dot、freecadcmd、Inkscape 与 OpenCADStudio 的单次渲染超时（毫秒）。
 */
export function resolveRenderBudgets(config: Config): {
  graphvizRenderTimeoutMs: number
  freecadRenderTimeoutMs: number
  inkscapeRenderTimeoutMs: number
  openCadStudioRenderTimeoutMs: number
} {
  return {
    graphvizRenderTimeoutMs: config.graphvizRenderTimeoutMs ?? DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS,
    freecadRenderTimeoutMs: config.freecadRenderTimeoutMs ?? DEFAULT_FREECAD_RENDER_TIMEOUT_MS,
    inkscapeRenderTimeoutMs: config.inkscapeRenderTimeoutMs ?? DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS,
    openCadStudioRenderTimeoutMs: config.openCadStudioRenderTimeoutMs ?? DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS,
  }
}

/**
 * 拼版工具的部署默认法域。
 *
 * 拼版一定落在某个法域的幅面上，部署配置的 `none`（退出落版）在这里没有意义，
 * 按 cnipa 处理；未配置时同样取 cnipa。
 * @param office - 部署配置的目标法域。
 * @returns 拼版使用的目标法域。
 */
export function resolveSheetOffice(office: FigureTargetOffice | undefined): TargetOffice {
  return office === undefined || office === 'none' ? 'cnipa' : office
}

/** 附图工具写入受管案件记录时登记的生产者身份。 */
export const FIGURE_TOOL_PRODUCER: CaseToolProducer = {
  id: 'patent-tools',
  version: '0.3.0',
  actorName: 'patent-tools',
}

/**
 * 判断部署是否完整发布正式成文所需的能力提供方。
 * @param providers - `patentFigureCapabilities` 服务值。
 * @returns 全部七项提供方均存在时为 true。
 */
export function publishesFilingProviders(providers: FigureCapabilityProviders | undefined): boolean {
  return providers !== undefined && FILING_PROVIDER_KEYS.every(key => providers[key] !== undefined)
}

/**
 * 把已解析的校验请求换成受管工具作用域；没有解析出请求时不产生作用域。
 * @param ctx - 插件上下文。
 * @param exec - 工具执行上下文。
 * @param parsed - 解析后的校验请求。
 * @param args - 工具原始入参，作为作用域请求体。
 * @returns 受管工具作用域；解析结果为空时为 undefined。
 */
export function resolveParsedFigureScope(
  ctx: Context,
  exec: ToolRunContext,
  parsed: ReturnType<typeof parseVerifyFigureRequest>,
  args: unknown,
): Promise<CaseToolScope | undefined> {
  if (parsed === undefined) return Promise.resolve(undefined)
  return resolveManagedToolScope(ctx, exec, {
    action: parsed.action,
    ...(parsed.caseId === undefined ? {} : { caseId: parsed.caseId }),
    targetDomainType: parsed.targetDomainType,
    request: args,
    producer: FIGURE_TOOL_PRODUCER,
  })
}

/**
 * 能力预检读取的部署事实：只报告布尔可用性，不读取或输出密钥值。
 * 服务与提供方按调用惰性解析，晚挂载的审批服务或能力提供方也能被看到。
 * @param wiring - 组合点服务与配置。
 * @returns 每次调用返回当前部署能力快照的函数。
 */
export function figureDeploymentCapability(wiring: PatentToolWiring): () => FigureDeploymentCapability {
  const signing = resolveApprovalSignerSettings({
    issuer: wiring.config.figureApprovalIssuer,
    signingKey: wiring.config.figureApprovalKey,
  })
  if (signing.kind === 'invalid') {
    throw new PatentToolError(
      'setup_required',
      `附图审批签发配置无效（Config.figureApprovalIssuer / Config.figureApprovalKey）：${signing.reason}`,
    )
  }
  const signingIssuer = signing.kind === 'configured'
  const signingKey = signing.kind === 'configured'
  return () => {
    const providers = wiring.ctx.get(PATENT_FIGURE_CAPABILITIES_SERVICE)
    return {
      approvalVerifier: providers?.approvals !== undefined,
      filingProviders: publishesFilingProviders(providers),
      signingIssuer,
      signingKey,
      approvalService: wiring.ctx.get('approval') !== undefined,
    }
  }
}

/**
 * 读取部署配置的字体文件并计算摘要；文件不可读时在插件加载期失败。
 * @param paths - `Config.figureFontFiles`。
 * @returns 字体族与完整 sha256 列表。
 * @throws PatentToolError 任一文件不可读时。
 */
export function resolveFigureFontFiles(
  paths: readonly string[] | undefined,
): readonly { readonly family: string; readonly sha256: string }[] {
  if (paths === undefined) return []
  return paths.map((path) => {
    let bytes: Buffer
    try {
      bytes = readFileSync(path)
    } catch (error) {
      throw new PatentToolError(
        'setup_required',
        `字体文件不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- readFileSync 只以 Error 抛出 */ String(error)}`,
      )
    }
    return {
      family: basename(path, extname(path)),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  })
}

/**
 * CJK 文本检测（决定平台字体）。
 * @param labels - 图内可见文本。
 * @returns 任一文本含 CJK 字符时为 true。
 */
export function hasCjk(labels: readonly string[]): boolean {
  return labels.some(label => /[\u3400-\u9fff]/.test(label))
}

/**
 * DOT 字体：Config.dotFont 覆盖；否则 CJK 时按平台候选，非 CJK 默认 Helvetica。
 * @param config - 插件配置。
 * @param labels - 图内可见文本。
 * @param platform - 平台（缺省 `process.platform`；测试可注入）。
 * @returns DOT 的 fontname。
 */
export function resolveDotFont(
  config: Config,
  labels: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  if (config.dotFont !== undefined && config.dotFont !== '') return config.dotFont
  if (!hasCjk(labels)) return 'Helvetica'
  switch (platform) {
    case 'darwin':
      return 'PingFang SC'
    case 'win32':
      return 'Microsoft YaHei'
    default:
      return 'Noto Sans CJK SC'
  }
}

/** 正式成文要求的完整 `patentFigureCapabilities` 提供方集合。 */
export const FILING_PROVIDER_KEYS = [
  'verification',
  'artifacts',
  'approvals',
  'deliveries',
  'caseChecks',
  'filingPreflight',
  'filingReview',
] as const satisfies readonly (keyof FigureCapabilityProviders)[]
