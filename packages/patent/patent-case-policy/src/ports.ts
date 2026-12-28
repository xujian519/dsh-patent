/**
 * Narrow host ports consumed by the managed-case policy service. The policy
 * evaluates requests through these surfaces instead of reaching host services
 * directly; `adapters.ts` binds them to the Cordis runtime.
 * @module @deepseek-ai/dsh-patent-case-policy/ports
 */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'

/** Agent surface the policy reads: the Session whose log holds the case binding. */
export interface PolicyAgent {
  /** Session whose model and tool traffic is governed by the policy. */
  readonly session: Session
}

/** Opaque tool-call identity recorded on durable audit markers. */
export type PolicyCallId = ToolCallId

/** Resolved path identity used for workspace containment checks. */
export interface PolicyPathTarget {
  /** Backend-stable key; equal keys identify the same path. */
  readonly targetKey: string
  /** Model/UI-facing path reported in external-change markers. */
  readonly displayPath: string
}

/** Options for resolving a model-supplied path. */
export interface PolicyResolveOptions {
  /** Base directory for relative paths. */
  readonly cwd?: string
  /** Cancellation signal forwarded to backends that perform I/O. */
  readonly signal?: AbortSignal
}

/** Narrow file-system surface needed to classify file tool targets. */
export interface PolicyFileSystem {
  /**
   * Resolve a path into a stable target identity.
   * @param path - Path supplied by the model or configuration.
   * @param options - Optional base directory and cancellation signal.
   * @returns Resolved target identity.
   */
  resolve(path: string, options?: PolicyResolveOptions): Promise<PolicyPathTarget>
  /**
   * Return whether one resolved target lies inside another.
   * @param root - Candidate containing directory.
   * @param target - Candidate contained path.
   * @returns True when `target` is at or below `root`.
   */
  contains(root: PolicyPathTarget, target: PolicyPathTarget): boolean
}

/** Narrow patch-parsing surface that turns one model patch into touched paths. */
export interface PolicyPatchParser {
  /**
   * Extract every added, updated, deleted, or moved path from one patch.
   * @param input - Patch text supplied by the model.
   * @returns Touched paths in patch order, or undefined when the patch cannot be parsed.
   */
  paths(input: string): readonly string[] | undefined
}

/** Live Agent lookup used to inherit bindings from parent Sessions. */
export interface PolicyAgentDirectory {
  /**
   * Look up the live Session owned by one Agent identity.
   * @param sessionId - Session identity shared with its owning Agent.
   * @returns The live Session, or undefined when no Agent owns that identity.
   */
  sessionOf(sessionId: SessionId): Session | undefined
}

/** Registered tool facts read when validating a managed-tool declaration. */
export interface PolicyToolCatalog {
  /**
   * Read the access class of the live tool registered under a name.
   * @param name - Registered tool name.
   * @returns The tool's access class, or undefined when the tool is absent or unclassified.
   */
  accessOf(name: string): 'file' | 'network' | 'interactive' | undefined
}

/** Model-request attributes evaluated against active case restrictions. */
export interface PolicyModelRequest {
  /** Session whose model request is being admitted; absent bypasses the policy. */
  readonly sessionId?: SessionId
  /** Registered provider route id. */
  readonly provider: string
  /** Provider model id. */
  readonly model: string
  /** Auxiliary request purpose; absent means ordinary conversation. */
  readonly purpose?: string
}

/** Non-retryable denial returned to a blocked model-request caller. */
export interface PolicyModelDenial {
  /** `REQUEST_BLOCKED` failure carrying the localized reason. */
  readonly failure: { readonly code: 'REQUEST_BLOCKED'; readonly message: string }
}

/** Model-request admission registration surface. */
export interface PolicyModelAdmission {
  /**
   * Observe each final provider-bound model request.
   * @param handler - Admission callback returning a denial or undefined.
   * @returns Disposer removing the listener.
   */
  register(handler: (request: Readonly<PolicyModelRequest>) => Promise<PolicyModelDenial | undefined>): () => void
}

/** Host ports consumed by the managed-case policy service. */
export interface PolicyPorts {
  /** Narrow file-system port. */
  readonly fs: PolicyFileSystem
  /** Patch parser port. */
  readonly patch: PolicyPatchParser
  /** Live Agent lookup port. */
  readonly agents: PolicyAgentDirectory
  /** Registered tool facts used to validate managed declarations. */
  readonly tools: PolicyToolCatalog
  /** Model-request admission port. */
  readonly modelAdmission: PolicyModelAdmission
}
