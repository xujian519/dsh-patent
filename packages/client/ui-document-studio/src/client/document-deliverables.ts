/**
 * Document-studio produced-file definition and view target. The vocabulary is
 * the mutation tools' logged arguments (the same derivation `ui-deliverables`
 * publishes per turn): a supported file-mutation call contributes its target
 * path. The studio also folds the `document_deliver` registration tool: its
 * call arguments (logged with the tool/call event) carry the delivered files,
 * formats, gate state, and brief reference, so a registered entry augments
 * the mutation-derived entry with that metadata. This package owns its own
 * turn-scoped key so the studio works whether or not `ui-deliverables` is
 * composed in; the view target folds every turn in the window into one
 * first-seen ordered list.
 */
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import { isRecord } from '@deepseek-ai/dsh-value'
import { isAbsoluteWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type {
  ConversationNodeDefinition, ConversationTimelineSnapshot, ConversationViewBuilder,
  ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'

/** The `document_deliver` registration tool's name, as logged in tool/call. */
export const DOCUMENT_DELIVER_TOOL = 'document_deliver'

/** Check statuses a `document_deliver` result records. */
const DOCUMENT_CHECK_STATUSES = ['checked', 'unchecked', 'unreadable'] as const

/** One machine-derived finding, as the registration recorded it. */
interface DocumentCheckFinding {
  /** The check that produced the finding. */
  readonly check: string
  /** `block` refused delivery; `warn` reported it and registered anyway. */
  readonly level: string
  /** One line naming what was found and where. */
  readonly detail: string
  /** 1-based line of the checked text; absent for a finding with no position. */
  readonly line?: number
}

/** One delivered file's deterministic check outcome, as the registration recorded it. */
interface DocumentCheckReport {
  /** `checked` ran over the whole file, `unchecked` has no reader, `unreadable` could not be read. */
  readonly status: (typeof DOCUMENT_CHECK_STATUSES)[number]
  /** Why the checks did not run, or ran over incomplete text; absent when they ran over the whole file. */
  readonly reason?: string
  /** The findings the harness computed, empty for a clean file. */
  readonly findings: readonly DocumentCheckFinding[]
  /** Host file version observed when the bytes were checked; absent on older results. */
  readonly version?: string
  /**
   * Host-resolved canonical path of the file this report checked; absent on
   * results recorded before it existed. It joins the report to the delivered
   * file no matter which spelling the registration declared.
   */
  readonly identity?: string
}

/** Registration-level facts a `document_deliver` result records beside its check reports. */
interface RegistrationFacts {
  /** Style the deterministic checks ran against; absent when the result recorded none. */
  readonly style?: string
  /** What the declaration itself got wrong, one line each; absent when nothing did. */
  readonly warnings?: readonly string[]
}

/** One produced file with its first-producing turn event seq and optional registration metadata. */
export interface DocumentDeliverable {
  readonly seq: number
  /** The path as the tool declared it: display copy, keeping the caller's spelling. */
  readonly path: string
  /**
   * Host-resolved canonical path, when the log recorded one. This — not `path`
   * — is the file's identity: two spellings of one file are one deliverable,
   * and a check verdict follows the file rather than the spelling.
   */
  readonly identity?: string
  /** Export format announced by a `document_deliver` registration. */
  readonly format?: string
  /** Quality-gate state announced by a `document_deliver` registration. */
  readonly gate?: { readonly p0: readonly string[]; readonly p1: readonly string[] }
  /**
   * Machine-derived check outcome recorded on the registration's tool result;
   * absent for a file that was never registered and for a registration whose
   * result carried no readable check metadata.
   */
  readonly checks?: DocumentCheckReport
  /**
   * The recorded verdict was withdrawn because the file changed after it was
   * checked, so the current bytes are unverified. Derived from the fold (not
   * from a workspace stat), so a reloaded session reports it too.
   */
  readonly checksWithdrawn?: true
  /** Brief reference path announced by a `document_deliver` registration. */
  readonly briefRef?: string
  /** Style the registration's deterministic checks ran against. */
  readonly verifiedStyle?: string
  /** Registration-level warnings: what the declaration itself got wrong, one line each. */
  readonly registrationWarnings?: readonly string[]
}

/** A `document_deliver` call the harness refused, with the reason it recorded. */
export interface DocumentRegistrationRejection {
  /** Seq of the failed `tool/result` event. */
  readonly seq: number
  /** The files the refused registration named, in declaration order. */
  readonly paths: readonly string[]
  /** Why the registration was refused: the recorded reason, else the result's text. */
  readonly message: string
}

/** Turn-scoped produced-file facts published under `documentDeliverables`. */
export interface DocumentTurnDeliverables {
  readonly produced: readonly DocumentDeliverable[]
  /** The latest refused registration in this turn, if the harness refused one. */
  readonly rejected?: DocumentRegistrationRejection
}

/** Studio snapshot: session-wide produced files in first-seen order. */
export interface DocumentDeliverablesSnapshot {
  readonly produced: readonly DocumentDeliverable[]
  /**
   * The latest refused registration in the window. A turn that registers a
   * deliverable settles it; any other later turn leaves it standing.
   */
  readonly rejection?: DocumentRegistrationRejection
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Successful mutations and deliverable registrations accumulated in one Turn. */
    documentDeliverables: DocumentTurnDeliverables
  }

  interface ConversationViewSnapshotMap {
    /** Session-wide produced files folded from every Turn. */
    documentDeliverables: DocumentDeliverablesSnapshot
  }
}

/** Stable target key the studio view reads from the session snapshot. */
export const DOCUMENT_DELIVERABLES_TARGET = 'documentDeliverables'

/** The registration metadata a `document_deliver` call declares. */
interface DeliverRegistration {
  readonly files: ReadonlyArray<{ readonly path: string; readonly format: string }>
  readonly gate: { readonly p0: readonly string[]; readonly p1: readonly string[] }
  readonly briefRef?: string
}

/** One tool call's stored facts: its parsed registration and args-derived mutation path. */
interface CallEntry {
  readonly registration?: DeliverRegistration
  /** Mutation path derived from the logged arguments; null when the call is not a supported mutation. */
  readonly producedPath: string | null
}

interface DocumentDeliverablesState extends DocumentTurnDeliverables {
  readonly turn: number
  readonly calls: ReadonlyMap<string, CallEntry>
}

/**
 * The refusal text a failed `document_deliver` result records: the structured
 * reason when the tool supplied one, else the text blocks of the model-facing
 * message. Both are logged with the result, so a replayed session reports the
 * same refusal.
 * @param data - the `tool/result` event data.
 * @returns the refusal text, or undefined when the result carries none.
 */
function failureText(data: {
  readonly error?: { readonly reason?: string }
  readonly message: { readonly content: readonly { readonly type: string; readonly text?: string }[] }
}): string | undefined {
  const reason = data.error?.reason?.trim()
  if (reason !== undefined && reason !== '') return reason
  const text = data.message.content
    .flatMap(block => block.type === 'text' && block.text !== undefined ? [block.text] : [])
    .join('\n')
    .trim()
  return text === '' ? undefined : text
}

/**
 * Parse a `document_deliver` call's logged arguments. Invalid or
 * non-matching payloads degrade to undefined: the studio then falls back to
 * the mutation-derived list (the visible degrade path, never a crash).
 * @param callName - the logged tool name.
 * @param argumentsJson - the logged lossless-JSON arguments string.
 * @returns the declared registration, or undefined when not a deliverable registration.
 */
export function parseDeliverRegistration(
  callName: string, argumentsJson: string,
): DeliverRegistration | undefined {
  if (callName !== DOCUMENT_DELIVER_TOOL) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  return normalizeDeliverRegistration(parsed)
}

/** Narrow an unknown payload to a registration, or undefined when any part is malformed. */
function normalizeDeliverRegistration(value: unknown): DeliverRegistration | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.files)) return undefined
  const files: Array<{ path: string; format: string }> = []
  for (const entry of record.files) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const file = entry as Record<string, unknown>
    if (typeof file.path !== 'string' || typeof file.format !== 'string') return undefined
    files.push({ path: file.path, format: file.format })
  }
  const gate = record.gate
  if (typeof gate !== 'object' || gate === null) return undefined
  const gateRecord = gate as Record<string, unknown>
  if (!Array.isArray(gateRecord.p0) || !gateRecord.p0.every(item => typeof item === 'string')) return undefined
  if (gateRecord.p1 !== undefined && (!Array.isArray(gateRecord.p1) || !gateRecord.p1.every(item => typeof item === 'string'))) {
    return undefined
  }
  const p1 = Array.isArray(gateRecord.p1) ? gateRecord.p1 : []
  const briefRef = record.brief_ref !== undefined && typeof record.brief_ref === 'string'
    ? record.brief_ref
    : undefined
  return {
    files,
    gate: { p0: gateRecord.p0, p1 },
    ...briefRef !== undefined ? { briefRef } : {},
  }
}

/** Narrow one recorded finding, or undefined when any field is malformed. */
function normalizeCheckFinding(value: unknown): DocumentCheckFinding | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.check !== 'string' || typeof value.level !== 'string' || typeof value.detail !== 'string') return undefined
  if (value.line !== undefined && (typeof value.line !== 'number' || !Number.isInteger(value.line))) return undefined
  return {
    check: value.check,
    level: value.level,
    detail: value.detail,
    ...value.line === undefined ? {} : { line: value.line },
  }
}

/**
 * Narrow the registration-level fields of one `document_deliver` result's
 * metadata: the style its checks ran against and what the declaration got
 * wrong.
 *
 * These are annotations rather than a verdict, so an unreadable field degrades
 * on its own instead of rejecting the payload: the check reports are parsed
 * separately and keep their own fail-closed rule.
 * @param meta - the `meta` field of a `tool/result` event.
 * @returns the recorded facts; every field is absent when the payload lacks it.
 */
export function parseRegistrationFacts(meta: unknown): RegistrationFacts {
  if (!isRecord(meta)) return {}
  const style = typeof meta.style === 'string' && meta.style.trim() !== '' ? meta.style : undefined
  // A declaration that repeats one mistake reports one note: the text is the
  // identity, and the studio renders the notes as a keyed list.
  const warnings = Array.isArray(meta.warnings) && meta.warnings.every(warning => typeof warning === 'string')
    ? [...new Set(meta.warnings as readonly string[])]
    : undefined
  return {
    ...style === undefined ? {} : { style },
    ...warnings === undefined || warnings.length === 0 ? {} : { warnings },
  }
}

/**
 * Narrow the `meta` of one `document_deliver` result to its per-path check
 * reports.
 *
 * The metadata is opaque to the core and may be absent (a result logged before
 * the checks existed), malformed, or written by a newer harness, so anything
 * unrecognized rejects the whole payload: the studio then shows no machine-check
 * badge at all, never a badge computed from a half-read record.
 * @param meta - the `meta` field of a `tool/result` event.
 * @returns the reports keyed by delivered path, or undefined when the payload is not a check record.
 */
export function parseCheckReports(meta: unknown): ReadonlyMap<string, DocumentCheckReport> | undefined {
  if (!isRecord(meta) || !Array.isArray(meta.checks)) return undefined
  const reports = new Map<string, DocumentCheckReport>()
  for (const entry of meta.checks) {
    if (!isRecord(entry)) return undefined
    if (typeof entry.path !== 'string' || !Array.isArray(entry.findings)) return undefined
    if (!DOCUMENT_CHECK_STATUSES.some(status => status === entry.status)) return undefined
    if (entry.reason !== undefined && typeof entry.reason !== 'string') return undefined
    if (entry.identity !== undefined && pathValue(entry.identity) === null) return undefined
    if (entry.version !== undefined && (typeof entry.version !== 'string' || entry.version.trim() === '')) return undefined
    const findings: DocumentCheckFinding[] = []
    for (const raw of entry.findings) {
      const finding = normalizeCheckFinding(raw)
      if (finding === undefined) return undefined
      findings.push(finding)
    }
    const status = entry.status as DocumentCheckReport['status']
    reports.set(entry.path, {
      status,
      ...typeof entry.reason === 'string' ? { reason: entry.reason } : {},
      findings,
      ...typeof entry.version === 'string' ? { version: entry.version } : {},
      ...typeof entry.identity === 'string' ? { identity: entry.identity } : {},
    })
  }
  return reports
}

/**
 * Extract the produced path from a supported first-party mutation call.
 * Session `tool/call` events are root calls; Code Dispatch children do not
 * enter this Definition independently.
 * @param name - wire tool name.
 * @param argsRaw - model-produced JSON arguments.
 * @returns the mutation path, or null when the call is not a supported mutation.
 */
// Intentional duplicate of ui-deliverables' mutationPath: the two packages
// own separate turn keys and must compose independently
// (packages/client/AGENTS.md forbids cross-package value imports).
/* jscpd:ignore-start */
export function mutationPath(name: string, argsRaw: string): string | null {
  let args: unknown
  try {
    args = JSON.parse(argsRaw) as unknown
  } catch {
    return null
  }
  if (!isRecord(args)) return null
  switch (name) {
    case 'write':
      return typeof args.content === 'string' ? pathValue(args.file_path) : null
    case 'edit':
      return validEditArgs(args) ? pathValue(args.file_path) : null
    case 'str_replace_editor':
      return editorMutationPath(args)
    default:
      return null
  }
}

/** Validate the fields that an `edit` execution requires. */
function validEditArgs(args: Readonly<Record<string, unknown>>): boolean {
  return typeof args.old_string === 'string'
    && args.old_string.length > 0
    && typeof args.new_string === 'string'
    && args.old_string !== args.new_string
    && (args.replace_all === undefined || typeof args.replace_all === 'boolean')
}

/** Extract a path only from a complete mutating editor command. */
function editorMutationPath(args: Readonly<Record<string, unknown>>): string | null {
  const path = pathValue(args.path)
  if (path === null) return null
  switch (args.command) {
    case 'create':
      return typeof args.file_text === 'string' ? path : null
    case 'str_replace':
      return typeof args.old_str === 'string'
        && args.old_str.length > 0
        && (args.new_str === undefined || typeof args.new_str === 'string')
        ? path
        : null
    case 'insert':
      return typeof args.insert_line === 'number'
        && Number.isInteger(args.insert_line)
        && args.insert_line >= 0
        && typeof args.new_str === 'string'
        ? path
        : null
    default:
      return null
  }
}

/** A non-blank path preserves the exact spelling supplied to the tool. */
function pathValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/**
 * The canonical target a settled mutation recorded, retaining a legacy
 * argument path that is already absolute.
 *
 * A relative declared path is not an identity: only a resolved path joins the
 * mutation to a registration that spelled the same file differently, so an
 * unresolved one degrades to "no canonical identity" rather than to a second
 * key.
 * @param argumentPath - the declared path from the mutation's logged arguments.
 * @param meta - the `meta` field of the mutation's `tool/result` event.
 * @returns the absolute identity, or undefined when neither source has one.
 */
function mutationIdentity(argumentPath: string, meta: unknown): string | undefined {
  if (isRecord(meta) && typeof meta.path === 'string' && isAbsoluteWorkspacePath(meta.path)) return meta.path
  return isAbsoluteWorkspacePath(argumentPath) ? argumentPath : undefined
}

/* jscpd:ignore-end */

/**
 * The entry one settled mutation contributes: its declared path for display and,
 * when the result resolved one, the canonical identity the fold keys on.
 * @param seq - the settling `tool/result` event seq.
 * @param path - the mutation's declared path.
 * @param meta - the `meta` field of the mutation's `tool/result` event.
 * @returns the produced-file entry for this mutation.
 */
function mutationEntry(seq: number, path: string, meta: unknown): DocumentDeliverable {
  const identity = mutationIdentity(path, meta)
  return { seq, path, ...identity === undefined ? {} : { identity } }
}

function registeredEntries(
  seq: number, registration: DeliverRegistration, facts: RegistrationFacts,
  checks: ReadonlyMap<string, DocumentCheckReport> | undefined,
): DocumentDeliverable[] {
  return registration.files.map((file) => {
    const report = checks?.get(file.path)
    return {
      seq,
      path: file.path,
      ...report?.identity === undefined ? {} : { identity: report.identity },
      format: file.format,
      gate: registration.gate,
      ...report === undefined ? {} : { checks: report },
      ...registration.briefRef !== undefined ? { briefRef: registration.briefRef } : {},
      ...facts.style === undefined ? {} : { verifiedStyle: facts.style },
      ...facts.warnings === undefined ? {} : { registrationWarnings: facts.warnings },
    }
  })
}

/** Turn-local successful mutation + registration accumulator; it publishes no view Node. */
// Intentional duplicate of ui-deliverables' deliverablesDefinition (same
// accumulator skeleton, own turn key) — keep the two packages in sync.
/* jscpd:ignore-start */
export const documentDeliverablesDefinition: ConversationNodeDefinition<DocumentDeliverablesState> = {
  kind: 'documentDeliverables',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'tool/call') return { id: String(event.data.turn), role: 'update' }
    if (event.type === 'tool/result' && isAppendSurfaceEvent(event)) {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('documentDeliverables start requires turn/start')
    return { turn: match.event.data.turn, calls: new Map(), produced: [] }
  },
  update: (context, match) => {
    if (match.event.type === 'tool/call') {
      const calls = new Map(context.state.calls)
      const registration = parseDeliverRegistration(match.event.data.name, match.event.data.arguments)
      calls.set(String(match.event.data.callId), {
        ...registration !== undefined ? { registration } : {},
        // A registration call contributes its files at result time; a mutation
        // call contributes its args-derived path.
        producedPath: registration === undefined
          ? mutationPath(match.event.data.name, match.event.data.arguments)
          : null,
      })
      return { ...context.state, calls }
    }
    if (match.event.type !== 'tool/result') return context.state
    const callId = String(match.event.data.message.source.callId)
    const call = context.state.calls.get(callId)
    if (match.event.data.message.isError === true) {
      if (call?.registration === undefined) return context.state
      const message = failureText(match.event.data)
      if (message === undefined) return context.state
      return {
        ...context.state,
        rejected: {
          seq: match.event.seq,
          paths: call.registration.files.map(file => file.path),
          message,
        },
      }
    }
    const additions = call?.registration !== undefined
      ? registeredEntries(
        match.event.seq, call.registration, parseRegistrationFacts(match.event.data.meta),
        parseCheckReports(match.event.data.meta),
      )
      : call === undefined || call.producedPath === null
        ? []
        : [mutationEntry(match.event.seq, call.producedPath, match.event.data.meta)]
    // A registration that the harness accepted settles an earlier refusal in
    // this turn; any other settle leaves the refusal standing. A registration
    // declaring no files adds no entry, so the session fold keeps the earlier
    // refusal: nothing replaced the deliverable that was refused.
    const cleared = call?.registration !== undefined && context.state.rejected !== undefined
    if (additions.length === 0 && !cleared) return context.state
    return {
      turn: context.state.turn,
      calls: context.state.calls,
      produced: additions.length === 0 ? context.state.produced : [...context.state.produced, ...additions],
      ...context.state.rejected !== undefined && !cleared ? { rejected: context.state.rejected } : {},
    }
  },
  buildLocationData: (context, scope) => scope !== 'turn' || context.state === undefined
    ? null
    : {
      kind: 'turn',
      turn: context.state.turn,
      key: 'documentDeliverables',
      value: {
        produced: context.state.produced,
        ...context.state.rejected === undefined ? {} : { rejected: context.state.rejected },
      },
    },
}
/* jscpd:ignore-end */

const EMPTY: DocumentDeliverablesSnapshot = { produced: [] }

/**
 * Upgrade one stored entry with a later entry's registration metadata, keeping its first seq.
 *
 * A machine-check verdict describes the exact bytes it was computed from, so it
 * survives only when the newest entry carries one. A mutation-derived entry (a
 * supported file-mutation call records only its target path) rewrote those
 * bytes, and a registration whose result carried no readable check metadata
 * renewed the declaration without renewing the verification: both leave the
 * file unverified rather than inheriting an older verdict, and both record
 * {@link DocumentDeliverable.checksWithdrawn} so the withdrawal itself is
 * visible and replays. The announced format, gate, and brief reference stay
 * when the later entry omits them, because the registration is still what the
 * deliverable was declared with.
 */
function augmented(previous: DocumentDeliverable, next: DocumentDeliverable): DocumentDeliverable {
  const base: DocumentDeliverable = {
    seq: previous.seq,
    // The first-seen spelling stays the display copy; identity carries the join.
    path: previous.path,
    ...previous.identity === undefined ? {} : { identity: previous.identity },
    ...previous.format === undefined ? {} : { format: previous.format },
    ...previous.gate === undefined ? {} : { gate: previous.gate },
    ...previous.briefRef === undefined ? {} : { briefRef: previous.briefRef },
  }
  // Only `next.checks` can reinstate a verdict, so an entry without one
  // withdraws whatever the earlier entry recorded — including an earlier
  // withdrawal, which stays withdrawn.
  const withdrawn = next.checks === undefined
    && (previous.checks !== undefined || previous.checksWithdrawn === true)
  return {
    ...base,
    ...next.identity !== undefined ? { identity: next.identity } : {},
    ...next.format !== undefined ? { format: next.format } : {},
    ...next.gate !== undefined ? { gate: next.gate } : {},
    ...next.checks !== undefined ? { checks: next.checks } : {},
    ...withdrawn ? { checksWithdrawn: true as const } : {},
    ...next.briefRef !== undefined ? { briefRef: next.briefRef } : {},
    // The check style and the declaration warnings describe the newest
    // registration the same way the verdict does: a later entry that records
    // neither leaves the row without them rather than inheriting an older
    // registration's context.
    ...next.verifiedStyle === undefined ? {} : { verifiedStyle: next.verifiedStyle },
    ...next.registrationWarnings === undefined ? {} : { registrationWarnings: next.registrationWarnings },
  }
}

/**
 * Fold produced-file entries into deliverables. Identity is the primary key:
 * two entries with different canonical identities never merge even when they
 * declare the same spelling. Only legacy entries without an identity may join
 * by declared path, and a path answered by more than one identity is ambiguous
 * rather than a stable key.
 */
function producedFromTimeline(timeline: ConversationTimelineSnapshot): DocumentDeliverablesSnapshot {
  const produced: DocumentDeliverable[] = []
  const byIdentity = new Map<string, number>()
  const byPath = new Map<string, Set<number>>()
  let rejection: DocumentRegistrationRejection | undefined
  for (const turn of timeline.turns.values()) {
    const data = turn.data.get('documentDeliverables')
    if (data === undefined) continue
    // A turn that ends on a refusal reports it; a turn that registered
    // something settles the refusal an earlier turn left standing.
    if (data.rejected !== undefined) rejection = data.rejected
    else if (data.produced.some(entry => entry.gate !== undefined)) rejection = undefined
    for (const entry of data.produced) {
      let index: number | undefined
      if (entry.identity !== undefined) {
        index = byIdentity.get(entry.identity)
        if (index === undefined) {
          const pathRows = byPath.get(entry.path)
          if (pathRows !== undefined && pathRows.size === 1) {
            const candidate = [...pathRows][0] as number
            const row = produced[candidate]
            if (row !== undefined && row.identity === undefined) index = candidate
          }
        }
      } else {
        const pathRows = byPath.get(entry.path)
        if (pathRows !== undefined && pathRows.size === 1) index = [...pathRows][0]
      }
      if (index === undefined) {
        index = produced.length
        produced.push(entry)
      } else {
        const previous = produced[index] as DocumentDeliverable
        produced[index] = augmented(previous, entry)
      }
      const row = produced[index] as DocumentDeliverable
      const paths = byPath.get(entry.path) ?? new Set<number>()
      paths.add(index)
      byPath.set(entry.path, paths)
      if (row.identity !== undefined) byIdentity.set(row.identity, index)
    }
  }
  return { produced, ...rejection === undefined ? {} : { rejection } }
}

class DocumentDeliverablesBuilder implements ConversationViewBuilder<ConversationViewNode, DocumentDeliverablesSnapshot> {
  readonly empty = EMPTY

  replace(input: {
    readonly nodes: readonly ConversationViewNode[]
    readonly timeline: ConversationTimelineSnapshot
  }): DocumentDeliverablesSnapshot {
    return producedFromTimeline(input.timeline)
  }

  apply(input: {
    readonly upserts: readonly ConversationViewNode[]
    readonly timeline: ConversationTimelineSnapshot
  }): DocumentDeliverablesSnapshot {
    return producedFromTimeline(input.timeline)
  }
}

/** Isolated per-session builder registered under {@link DOCUMENT_DELIVERABLES_TARGET}. */
export const documentDeliverablesViewDefinition: ConversationViewDefinition<ConversationViewNode, DocumentDeliverablesSnapshot> = {
  target: DOCUMENT_DELIVERABLES_TARGET,
  create: () => new DocumentDeliverablesBuilder(),
}
