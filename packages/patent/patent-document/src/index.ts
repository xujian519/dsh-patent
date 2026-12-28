/**
 * Function plugin porting the Sati patent document renderer into the DeepSeek
 * Harness: template resolution, brand injection, headless-Chrome PDF rendering
 * through ctx.subprocess, the render_patent_document tool, and the
 * verify_deliverable consistency check.
 * @module @deepseek-ai/dsh-patent-document
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { DEFAULT_PDF_TIMEOUT_MS } from './document/pdfRenderer.ts'
import { createRenderPatentDocumentTool } from './tool/render-patent-document.ts'
import { createVerifyDeliverableTool, deliverableSessionDirectory } from './tool/verify-deliverable.ts'
import type {} from '@deepseek-ai/dsh-patent-case-policy'

// Public library API: the ported document engine and the tool factories.
export * from './document/index.ts'
export { createRenderPatentDocumentTool, renderDocumentResult, TEMPLATE_IDS } from './tool/render-patent-document.ts'
export type { RenderPatentDocumentToolOptions } from './tool/render-patent-document.ts'
export { createVerifyDeliverableTool, renderDeliverableResult, verifyDeliverable } from './tool/verify-deliverable.ts'
export type { DeliverableArtifactInput, VerifyDeliverableInput, VerifyDeliverableOutput } from './tool/verify-deliverable.ts'

/** Cordis plugin name. */
export const name = 'patent-document'

/** Services the plugin requires before registration. */
export const inject = ['tools', 'subprocess']

/** Model-facing patent-document plugin configuration. */
export interface Config {
  /** Absolute Chrome executable used for PDF; overrides DSH_CHROME_PATH/CHROME_PATH discovery. */
  chromePath?: string
  /**
   * Explicit output directory used only when the matter directory cannot be resolved,
   * the call omits outputDir, and the call does not name a case id.
   */
  outputRoot?: string
  /** Work root (`workbenchCaseRoot`). One matter is `<root>/<case id>/`. */
  workbenchCaseRoot?: string
  /** Headless-Chrome print timeout in milliseconds; defaults to the renderer's exported default (120000). */
  pdfTimeoutMs: number
}

/** Schemastery configuration: optional Chrome override, default output directory, and print timeout. */
export const Config: z<Partial<Config>, Config> = z.object({
  chromePath: z.string(),
  outputRoot: z.string(),
  workbenchCaseRoot: z.string(),
  pdfTimeoutMs: z.number().step(1).min(1).default(DEFAULT_PDF_TIMEOUT_MS),
})

/**
 * Register the render_patent_document and verify_deliverable tools.
 * @param ctx - registrant context carrying the tool registry and subprocess service.
 *   An Agent call to verify_deliverable reads `workingDirectory` from this context at execution time.
 * @param config - deployment's Chrome path override, default output directory, and print timeout.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.tools.register(createRenderPatentDocumentTool({
    subprocess: ctx.subprocess,
    resolveCwd: async (exec) => {
      try {
        return await deliverableSessionDirectory(ctx, exec)
      } catch (error) {
        // 渲染工具在没有 working-directory 服务的组合里仍要按会话目录落盘；
        // 会话头是同一工作区的最后退路，其余错误（目录不可用）照常抛出。
        if (error instanceof ToolContextUnavailableError) {
          /* v8 ignore next -- deliverableSessionDirectory throws this only when the Agent is present */
          return exec.agent?.session.header.cwd ?? process.cwd()
        }
        throw error
      }
    },
    ...(config.chromePath !== undefined ? { chromePath: config.chromePath } : {}),
    ...(config.workbenchCaseRoot === undefined ? {} : { workRoot: config.workbenchCaseRoot }),
    ...(config.outputRoot === undefined ? {} : { outputRoot: config.outputRoot }),
    pdfTimeoutMs: config.pdfTimeoutMs,
  }))
  ctx.tools.register(createVerifyDeliverableTool(ctx))
  ctx.inject(['patentCasePolicy'], (scope) => {
    for (const declaration of [
      {
        name: 'render_patent_document',
        category: 'explicit-deny',
        caseAccess: 'write',
        baseRevisionMode: 'none',
        denyReason: '旧路径直接渲染交付文件到工作区，未接入受管案件作用域；正式成文请使用受管成文流程',
      },
      {
        name: 'verify_deliverable',
        category: 'explicit-deny',
        caseAccess: 'read',
        baseRevisionMode: 'none',
        denyReason: '直接读取工作区路径与交付文件，未接入受管案件作用域',
      },
    ] as const) {
      scope.effect(() => scope.patentCasePolicy.registerManagedToolDeclaration({ ...declaration, owner: 'patent-document' }), `patent-document: ${declaration.name}`)
    }
  })
}
