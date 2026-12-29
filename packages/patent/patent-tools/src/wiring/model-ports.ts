/**
 * 模型端口装配：按 Config 与运行期服务构造工作流与附图两条模型端口，以及附图输入模态门。
 * @module @deepseek-ai/dsh-patent-tools/wiring/model-ports
 */

import type { Context } from '@deepseek-ai/cordis'
import { createLlmModelPort } from '@deepseek-ai/dsh-patent-core'
import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import type { GenerateOptions, LlmResolvedModelInfo, ModelModality, StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveImageInputModalities } from '../figure/image-capability.ts'
import { PatentToolError } from '../error.ts'
import { figureRoute, resolveModelRoute } from '../model-route.ts'
import type { Config } from '../config.ts'

/**
 * The harness llm streaming service, when mounted.
 * @param ctx - plugin context.
 * @returns the llm service, or undefined when it is not mounted.
 */
export function resolveLlm(ctx: Context): { stream: (o: GenerateOptions) => AsyncIterable<StreamChunk> } | undefined {
  return ctx.get('llm')
}

/**
 * Build a model port over the harness llm service for one resolved route.
 * @param llm - the llm service.
 * @param route - the provider/model route.
 * @param maxTokens - the configured cap, if any.
 * @returns the model port.
 */
export function createRouteModelPort(
  llm: { stream: (o: GenerateOptions) => AsyncIterable<StreamChunk> },
  route: { provider: string; model: string },
  maxTokens: number | undefined,
): PatentModelPort {
  return createLlmModelPort(o => llm.stream(o), {
    provider: route.provider,
    model: route.model,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  })
}

/**
 * Build a ModelPort whose llm service and route are resolved on each call.
 * An explicit Config route stays fixed; the deployment-default route follows
 * the calling Agent's live selection and the current default.
 * @param ctx - plugin context.
 * @param config - plugin config.
 * @param fixedRoute - explicit Config route, or undefined for the deployment default.
 * @param sessionId - optional session identity for logged calls.
 * @param fallbackRoute - route reported while the deployment default is unavailable.
 * @returns a model port that fails loud while llm or the route is unavailable.
 */
export function createLateModelPort(
  ctx: Context,
  config: Config,
  fixedRoute?: { provider: string; model: string },
  sessionId?: NonNullable<GenerateOptions['sessionId']>,
  fallbackRoute?: { provider: string; model: string },
): PatentModelPort {
  const routeOf = () => fixedRoute ?? resolveModelRoute(ctx, config)
  const port: PatentModelPort = {
    stream(request, signal) {
      const route = routeOf()
      const llm = resolveLlm(ctx)
      if (route === undefined || llm === undefined) {
        throw new PatentToolError('setup_required', '未配置 LLM provider/model（Config.provider/model 或部署默认路由不可用），无法执行 LLM 工具。', {})
      }
      return createLlmModelPort(o => llm.stream(o), {
        provider: route.provider,
        model: route.model,
        ...(config.maxTokens === undefined ? {} : { maxTokens: config.maxTokens }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }).stream(request, signal)
    },
    bindSession(id) { return createLateModelPort(ctx, config, fixedRoute, id, fallbackRoute) },
  }
  if (fixedRoute === undefined) {
    port.withRoute = route => createLateModelPort(ctx, config, route)
    Object.defineProperty(port, 'route', { enumerable: true, get: () => routeOf() ?? fallbackRoute })
  } else {
    port.route = fixedRoute
  }
  return port
}

/**
 * Build a ModelPort from Config + ctx.llm, resolving the llm service and
 * deployment-default route after load so activation order does not freeze them.
 * An explicit Config route stays fixed; the deployment-default route follows
 * the calling Agent's live selection and the current default.
 * @param ctx - plugin context.
 * @param config - plugin config.
 * @returns the model port that resolves its route per call.
 */
export function buildModelPort(ctx: Context, config: Config): PatentModelPort {
  // Resolve once at load so a half-configured route fails before any tool runs.
  const initial = resolveModelRoute(ctx, config)
  const fixed = config.provider !== undefined && initial !== undefined ? initial : undefined
  return createLateModelPort(ctx, config, fixed, undefined, initial)
}

/**
 * Build the figure-model port the image analysis is sent on: same route the
 * image gate checks ({@link figureRoute}), so the gate verdict and the wire
 * route can never diverge. Undefined when the route or the llm service is
 * absent — the tool fails loud with setup guidance at execute.
 * @param ctx - plugin context.
 * @param config - plugin config.
 * @returns the figure model port, or undefined when the route or the llm service is absent.
 */
export function buildFigureModelPort(ctx: Context, config: Config): PatentModelPort | undefined {
  const route = figureRoute(ctx, config)
  const llm = resolveLlm(ctx)
  if (route === undefined || llm === undefined) return undefined
  return createRouteModelPort(llm, route, config.maxTokens)
}

/**
 * Build the image-gate capability resolver from ctx.llm.
 * @param ctx - registrant context carrying the llm service.
 * @returns the resolver, or `undefined` when no llm capability source exists.
 */
export function buildImageGateResolver(
  ctx: Context,
): ((provider: string, model: string) => Promise<readonly ModelModality[] | undefined>) | undefined {
  const llm = ctx.get('llm') as { resolveModelInfo?: (provider: string, model: string) => Promise<LlmResolvedModelInfo> } | undefined
  const resolveModelInfo = llm?.resolveModelInfo
  if (resolveModelInfo === undefined) return undefined
  return (provider, model) => resolveImageInputModalities(resolveModelInfo.bind(llm), provider, model)
}
