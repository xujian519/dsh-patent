/**
 * Model route resolution: the main provider/model route (Config, else the
 * deployment default) and the figure-analysis override. A half-configured route
 * fails at load before any tool runs; the deployment default is read whenever
 * the caller resolves, which the model port does at each call so a changed
 * default applies without a reload.
 * @module @deepseek-ai/dsh-patent-tools/model-route
 */

import type { Context } from '@deepseek-ai/cordis'
import { PatentToolError } from './error.ts'
import type { Config } from './config.ts'

/**
 * 从 Config 或部署默认路由解析 provider/model（agent-default-model 宿主服务）。
 * 部署默认路由在调用时读取；模型端口在每次调用前重解析，因此切换默认模型无需重载插件。
 * @param ctx - 插件上下文，用来读取宿主默认模型。
 * @param config - 插件配置。
 * @returns 解析出的路由；两者都未配置且宿主没有默认选择时为 undefined。
 * @throws PatentToolError `setup_required` 当 provider 与 model 只配置了一个——
 * 只配一半的意图无法猜，静默改用宿主默认模型会让调用落到错误的模型上。
 */
export function resolveModelRoute(ctx: Context, config: Config): { provider: string; model: string } | undefined {
  if (config.provider !== undefined && config.model !== undefined) {
    return { provider: config.provider, model: config.model }
  }
  if (config.provider !== undefined || config.model !== undefined) {
    throw new PatentToolError(
      'setup_required',
      `provider 与 model 必须同时配置（当前只配置了 ${config.provider === undefined ? 'model' : 'provider'}）：`
      + '只配一半会被静默忽略并改用宿主默认模型，可能落到未预期的模型上。',
      { provider: config.provider, model: config.model },
    )
  }
  const defaults = ctx.get('agentDefaultModel') as { currentSelection: () => { provider: string; model: string } } | undefined
  const selection = defaults?.currentSelection()
  if (selection !== undefined && selection.provider !== '' && selection.model !== '') {
    return { provider: selection.provider, model: selection.model }
  }
  return undefined
}

/**
 * Resolve the Config figure-model route for the image gate: imageModel override,
 * else provider/model, else the deployment default.
 * @param ctx - the plugin context carrying the deployment default model.
 * @param config - the plugin config.
 * @returns the route, or `undefined` when no route is configured.
 * @throws PatentToolError `setup_required` when imageModel sets only one of provider/model.
 */
export function figureRoute(ctx: Context, config: Config): { provider: string; model: string } | undefined {
  const imageModel = config.imageModel
  if (imageModel !== undefined && imageModel.provider !== undefined && imageModel.model !== undefined) {
    return { provider: imageModel.provider, model: imageModel.model }
  }
  if (imageModel !== undefined && (imageModel.provider !== undefined || imageModel.model !== undefined)) {
    throw new PatentToolError(
      'setup_required',
      `imageModel.provider 与 imageModel.model 必须同时配置（当前只配置了 ${imageModel.provider === undefined ? 'model' : 'provider'}）：`
      + '只配一半会被静默忽略并改用主 provider/model，可能让图片分析落到不支持图片的模型上。',
      { provider: imageModel.provider, model: imageModel.model },
    )
  }
  return resolveModelRoute(ctx, config)
}
