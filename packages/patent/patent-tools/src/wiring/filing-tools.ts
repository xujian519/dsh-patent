/**
 * 成文与案件日志类工具的注册。
 * @module @deepseek-ai/dsh-patent-tools/wiring/filing-tools
 */

import { resolveManagedToolAccess } from '../managed-scope.ts'
import { parseMatterLogRequest } from '../managed-declarations.ts'
import { toolCwdResolver } from '../tool/internal/cwd.ts'
import { createMatterLogAppendTool } from '../tool/matter-log-append.ts'
import { createPatentPdfDownloadTool } from '../tool/patent-pdf-download.ts'
import { createDownloadChannelRunner } from '../tool/patent-pdf-download-channel.ts'
import { createPatsnapFallbackResolver } from '../tool/patent-pdf-download-fallback.ts'
import { createKnowledgeNoteSaveTool } from '../tool/knowledge-note-save.ts'
import { createNoteFileWriter } from '../tool/knowledge-note-file-writer.ts'
import { createDownloadRunnerResolver } from './download-runner.ts'
import { FIGURE_TOOL_PRODUCER } from './figure-support.ts'
import { PatentToolWiring } from './types.ts'

/**
 * Register filing delivery tools: PDF download, knowledge notes, and the matter log.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
export function registerFilingTools(wiring: PatentToolWiring): void {
  // PDF download: the runner resolves ctx.patentData per call, because
  // patent-data declares inject:['subprocess'] and therefore activates after
  // this plugin (which injects ['tools'] only) — reading the service here would
  // freeze it as undefined in the shipped ordering. The unified ego stack routes
  // the download to ego-browser only; browseros-neo / playwright / browser-use
  // stay out of the download path, and a host without a usable browser falls
  // back to a browser-free scrape of the CDN link.
  const runEgo = createDownloadChannelRunner(() => wiring.ctx.get('patentData'))
  // PatSnap 兜底同样按调用解析：通道由 patent-data 的 Config 决定是否启用，
  // 缺 Key 时 createPatsnapChannel() 抛错，工具把它记进 warnings 并保留首次失败。
  const resolveFallback = createPatsnapFallbackResolver(() => wiring.ctx.get('patentData'))
  wiring.ctx.tools.register(createPatentPdfDownloadTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    runEgo,
    resolveFallback,
    fetchImpl: globalThis.fetch,
    resolveRunner: createDownloadRunnerResolver({ runEgo }),
  }))

  // Notes land as files under the configured noteDir (default <cwd>/99-知识库):
  // no storage service dependency, works in headless and web compositions.
  wiring.ctx.tools.register(createKnowledgeNoteSaveTool({
    writeNote: createNoteFileWriter(wiring.noteDir),
  }))

  // 案卷留档的唯一写入口：未接管案件仍作为交付前置门禁门票；受管案件登记不可变事件并重建日志视图。
  wiring.ctx.tools.register(createMatterLogAppendTool({
    resolveCwd: toolCwdResolver(wiring.ctx),
    resolveManagedAccess: async (exec, args) => {
      const parsed = parseMatterLogRequest(args)
      if (parsed === undefined) return undefined
      return resolveManagedToolAccess(wiring.ctx, exec, {
        action: parsed.action,
        ...(parsed.caseId === undefined ? {} : { caseId: parsed.caseId }),
        caseLevel: true,
        request: args,
        producer: FIGURE_TOOL_PRODUCER,
      })
    },
  }))
}
