/**
 * Remote API of the read-only patent figure workbench.
 *
 * Each method delegates to {@link WorkbenchCaseReader} and maps domain
 * failures to one typed Remote failure carrying the stable workbench error.
 * No method writes to the case directory.
 * @module @deepseek-ai/dsh-patent-workbench/rpc
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { WorkbenchCaseReader } from './case-reader.ts'
import { workbenchErrorOf } from './errors.ts'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

/** Deployment configuration for the read-only workbench. */
export interface Config {
  /**
   * Directory containing `<caseId>/` case directories; blank or absent exposes
   * an empty workbench. Relative paths resolve against the Host process cwd.
   */
  readonly caseRoot?: string
}

/**
 * Read-only Remote service exposing case summaries, figure snapshots,
 * immutable media, version history, and specification paragraphs.
 */
export class PatentWorkbenchService extends TypertRemoteService {
  /** Loader schema for the configured case root. */
  static Config: z<Config> = z.object({
    caseRoot: z.string(),
  })

  private readonly reader: WorkbenchCaseReader

  /**
   * @param ctx - Host context owning the service lifetime.
   * @param config - Configured case root.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'patentWorkbench')
    this.reader = new WorkbenchCaseReader(config.caseRoot)
  }

  /**
   * List every case summary in the configured root.
   * @param signal - Carrier cancellation signal.
   * @returns read-only case summaries.
   */
  @Remote('listCases')
  listCases(signal: AbortSignal): Promise<readonly CaseSummary[]> {
    return this.execute(signal, () => this.reader.listCaseSummaries(signal))
  }

  /**
   * Read one case summary.
   * @param caseId - Case directory name.
   * @param signal - Carrier cancellation signal.
   * @returns the case summary and current figure pointers.
   */
  @Remote('readCaseSummary')
  readCaseSummary(caseId: string, signal: AbortSignal): Promise<CaseSummary> {
    return this.execute(signal, () => this.reader.readCaseSummary(caseId, signal))
  }

  /**
   * List immutable artifact versions for one figure.
   * @param caseId - Case directory name.
   * @param figureId - Figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current version first, then historical versions.
   */
  @Remote('listFigureVersions')
  listFigureVersions(caseId: string, figureId: string, signal: AbortSignal): Promise<readonly WorkbenchFigureVersion[]> {
    return this.execute(signal, async () => {
      signal.throwIfAborted()
      return this.reader.listFigureVersions(caseId, figureId)
    })
  }

  /**
   * Read the current figure snapshot.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current immutable snapshot with checks and issues.
   */
  @Remote('readFigureSnapshot')
  readFigureSnapshot(caseId: string, figureId: string, signal: AbortSignal): Promise<FigureCaseSnapshot> {
    return this.execute(signal, () => this.reader.readFigureSnapshot(caseId, figureId, signal))
  }

  /**
   * Read one historical figure snapshot.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns snapshot for that immutable artifact.
   */
  @Remote('readFigureVersionSnapshot')
  readFigureVersionSnapshot(
    caseId: string,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<FigureCaseSnapshot> {
    return this.execute(signal, () => this.reader.readFigureVersionSnapshot(caseId, figureId, artifactRef, signal))
  }

  /**
   * Read the current version's SVG media.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns SVG text bound to the artifact delivery hash.
   */
  @Remote('readFigureMedia')
  readFigureMedia(caseId: string, figureId: string, signal: AbortSignal): Promise<WorkbenchFigureMediaPayload> {
    return this.execute(signal, () => this.reader.readFigureMedia(caseId, figureId, signal))
  }

  /**
   * Read one historical version's SVG media.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns SVG text from that artifact.
   */
  @Remote('readFigureVersionMedia')
  readFigureVersionMedia(
    caseId: string,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<WorkbenchFigureMediaPayload> {
    return this.execute(signal, () => this.reader.readFigureVersionMedia(caseId, figureId, artifactRef, signal))
  }

  /**
   * Resolve one specification paragraph locator.
   * @param caseId - Case directory name.
   * @param paragraphRef - `章节#序号` or `[0012]` locator.
   * @param signal - Carrier cancellation signal.
   * @returns found flag and resolved paragraph text.
   */
  @Remote('readSpecificationParagraph')
  readSpecificationParagraph(
    caseId: string,
    paragraphRef: string,
    signal: AbortSignal,
  ): Promise<WorkbenchSpecificationParagraph> {
    return this.execute(signal, async () => {
      signal.throwIfAborted()
      return this.reader.readSpecificationParagraph(caseId, paragraphRef)
    })
  }

  /** Run one reader operation and map failures onto the typed Remote failure branch. */
  private async execute<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    try {
      signal.throwIfAborted()
      return await operation()
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteError('gateway/cancelled', '工作台读取已取消', {})
      }
      const workbenchError = workbenchErrorOf(error)
      throw new RemoteError(
        'workbench/request-failed',
        workbenchError.message,
        { workbenchError },
        { cause: error },
      )
    }
  }
}
