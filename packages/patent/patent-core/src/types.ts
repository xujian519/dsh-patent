/**
 * Patent-domain model port: the canonical LLM-call vocabulary the patent engines
 * use, plus the StageProvider the workflow atoms consume. The dsh-llm adapter
 * mapping (createLlmModelPort) lives in ./model-port.ts.
 * @module @deepseek-ai/dsh-patent-core/types
 */

import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ClaimChart } from './claim-chart/protocol/types.ts'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Resolved claim-chart source reading policy: allowed roots, byte cap and base directory. */
export type ChartSourcePolicy = {
  /** Real paths of the allowed source roots; an empty list denies every source file. */
  readonly roots: readonly string[]
  /** Maximum UTF-8 byte length of one source file. */
  readonly maxBytes: number
  /** Base directory relative source paths resolve against. */
  readonly cwd: string
}

/** Outcome of resolving claim-chart source roots into a {@link ChartSourcePolicy}. */
export type ChartSourcePolicyResult =
  | { readonly ok: true; readonly policy: ChartSourcePolicy }
  | { readonly ok: false; readonly reason: string }

/** Outcome of reading one claim-chart source file. */
export type ChartSourceReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string }

/** Host claim-chart persistence the claim-chart atom uses when a case id is present. */
export interface StageClaimChartStore {
  /**
   * Load the chart previously persisted for one case, or null when absent or unreadable.
   * @param caseId - Case identity.
   * @param chartId - Chart identity within the case.
   * @returns The stored chart, or null.
   */
  load(caseId: string, chartId: string): ClaimChart | null
  /**
   * Persist one chart and its Markdown rendering under the case directory.
   * @param chart - Chart to persist.
   * @param caseId - Case identity.
   * @returns Paths of the written JSON and Markdown files.
   */
  save(chart: ClaimChart, caseId: string): Promise<{ readonly jsonPath: string; readonly mdPath: string }>
}

/** Host file-backed claim-chart target source reader bound on {@link StageProvider}. */
export interface StageChartSourcePort {
  /**
   * Resolve configured roots into a reading policy whose roots are real paths.
   * @param roots - Configured roots; undefined resolves the working directory.
   * @param maxBytes - Byte cap for one source file.
   * @param cwd - Resolution base for relative roots and paths.
   * @returns The resolved policy, or the first invalid root's reason.
   */
  resolvePolicy(
    roots: readonly string[] | undefined,
    maxBytes: number,
    cwd: string,
  ): Promise<ChartSourcePolicyResult>
  /**
   * Read one source file under the policy's confinement, extension and size rules.
   * @param sourcePath - Source path from a chart target.
   * @param policy - Policy from {@link resolvePolicy}.
   * @returns The file text, or the reason it is unreadable.
   */
  read(sourcePath: string, policy: ChartSourcePolicy): Promise<ChartSourceReadResult>
}

/** One canonical model request the patent engines issue. */
export interface PatentModelRequest {
  /** The message list to send, in patent-domain canonical form. */
  messages: PatentModelMessage[]
  /**
   * Per-call temperature override; the port maps it into the harness
   * GenerateOptions. Absent leaves the route's default (or the port's fixed
   * option) in force.
   */
  temperature?: number
  /**
   * Requested JSON-schema shape for the model output. The harness LLM
   * vocabulary has no structured-output wire field today, so ports treat it
   * as advisory: enforcement is prompt-level and post-parse validation by the
   * consuming atom. Declared so a port can detect and surface the limitation
   * instead of silently claiming wire enforcement.
   */
  schema?: unknown
  /** Stable key for an adapter that can deduplicate a retried external call. */
  idempotencyKey?: string
}

/** One patent-domain canonical message. */
export interface PatentModelMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  /**
   * Durable image references sent with the message; only user messages carry
   * images. The refs point into the harness attachment store, so the port
   * maps them straight into image content blocks and the provider path
   * (normalization, per-route policy, upload/encode) stays the session one.
   */
  images?: readonly ImageAttachmentRef[]
}

/** Provider-reported token usage for one patent model call. */
export type PatentModelUsage = { inputTokens?: number; outputTokens?: number }

/** One streamed canonical model event. */
export type PatentModelEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; usage?: PatentModelUsage }

/**
 * The patent-domain LLM port: an async iterable of canonical events for one request.
 * Implementations adapt the harness LlmRuntime.stream vocabulary (P2.1).
 */
export interface PatentModelPort {
  stream(request: PatentModelRequest, signal?: AbortSignal): AsyncIterable<PatentModelEvent>
  /**
   * Provider route this port sends on. A fixed port reports the route it was
   * built with; a deployment-default port reports the route its next call
   * resolves. A model-call log records it as the call's envelope, so "which
   * provider/model produced this stage output" is answerable without the port's
   * creator; a fail-loud or injected test port has no route and logs none.
   */
  route?: { provider: string; model: string }
  /**
   * Rebind this port to one session identity, so every request it serves carries
   * `sessionId` on the harness call. A call a plugin makes outside the agent loop
   * is otherwise unattributable, and the keyless replay (which keys recorded
   * scripts by session) cannot re-serve it. Absent on injected test ports, whose
   * calls never need to bind to a recorded script.
   * @param sessionId - the session whose log records the calls.
   * @returns a port serving the same route under that session identity.
   */
  bindSession?(sessionId: NonNullable<GenerateOptions['sessionId']>): PatentModelPort
  /**
   * Derive a port sending on another provider/model route while keeping this
   * port's call controls. A deployment-default port implements this so a call
   * can follow the calling Agent's current model; a port built for an explicit
   * Config route or an injected test port omits it, pinning its own route.
   * Session binding is not inherited: bind the derived port when the call needs
   * a session identity (`loggedPatentModel` routes before it binds).
   * @param route - the provider and model the derived port sends on.
   * @returns a port on that route.
   */
  withRoute?(route: { provider: string; model: string }): PatentModelPort
}

/** One search hit the workflow atoms' search stage consumes. */
export interface StageSearchHit {
  /** Hit title (falls back to the patent number when the source omits one). */
  title: string
  /** Abstract snippet, when the source returns one. */
  snippet?: string
  /** Detail-page URL, when the source returns one. */
  url?: string
  /** Publication date the prior-art filter reads, when the source returns one. */
  publicationDate?: string
  /** Applicant as the source reports it; the search-coverage assignee dimension reads it. */
  assignee?: string
}

/**
 * The stage external-capability injection point the workflow host provides.
 * Builtin handlers degrade (return _error) rather than throw when a required
 * capability is missing, so a run stays batch-safe.
 */
export interface StageProvider {
  /** Case context id (may contain a {caseId} placeholder). */
  caseId?: string
  /**
   * String-based LLM call. When provided it takes precedence over the streaming
   * port (test injection and the simple string seam). The optional signal
   * propagates cancellation to the underlying call when the seam honors it.
   */
  callLLM?: (
    prompt: string,
    opts?: { jsonSchema?: unknown; temperature?: number; idempotencyKey?: string },
    signal?: AbortSignal,
  ) => Promise<string>
  /**
   * Streaming patent-domain model port. The atoms builtin/llm.ts bridges this
   * into the string call used by the LLM-dependent handlers when callLLM is absent.
   */
  llm?: PatentModelPort
  /**
   * Search one query and map source hits to the stage-hit vocabulary.
   * @param query - the patent query (keyword or boolean expression).
   * @param opts - optional stage options; currently only the hit cap.
   * @returns the mapped hits in source order.
   */
  search?: (query: string, opts?: { maxResults?: number; idempotencyKey?: string }) => Promise<StageSearchHit[]>
  /**
   * Compiled writing skills for one workflow stage id (`stagePatterns` key).
   * The host returns the stage's `<writing_skills>` block, or `undefined` when
   * the deployment declared no patterns for that stage. A missing callback
   * leaves atom and chain-stage prompts on the pattern index and `query_writing_patterns`.
   * @param stageId - the workflow stage id.
   * @returns the compiled block, or undefined when the stage has no map.
   */
  writingSkillsForStage?: (stageId: string) => string | undefined
  /**
   * Case-directory claim-chart persistence for the claim-chart atom. A host that
   * sets a non-empty `caseId` binds this; when it is absent the atom degrades
   * instead of silently dropping the write.
   */
  claimCharts?: StageClaimChartStore
  /**
   * File-backed reader for claim-chart target `sourcePath` files. Absent leaves
   * inline-text targets working and degrades targets that name a source file.
   */
  chartSources?: StageChartSourcePort
}
