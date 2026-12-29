/**
 * 专利 PDF 下载的运行器解析：按部署配置选择下载通道与回退解析器。
 * @module @deepseek-ai/dsh-patent-tools/wiring/download-runner
 */

import { type RunEgo } from '../tool/patent-pdf-download.ts'

/** Inputs for the patent PDF-download runner resolver. */
export type DownloadRunnerResolverOptions = {
  /** ego-browser batch runner (fail-loud stub when patent-data is not mounted). */
  runEgo: RunEgo
}

/**
 * Build the download-runner resolver for patent_pdf_download.
 *
 * The download channel always runs the wired ego runner. A backend probe used
 * to run once per download and discard its result; the caller already resolves
 * the ego channel from patent-data, so probing only added latency.
 * @param options - the ego runner.
 * @returns a resolver returning the ego runner.
 */
export function createDownloadRunnerResolver(options: DownloadRunnerResolverOptions): () => Promise<RunEgo> {
  return () => Promise.resolve(options.runEgo)
}
