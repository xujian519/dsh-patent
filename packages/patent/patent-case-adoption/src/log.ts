import type { MatterLogAnalysis, ParsedMatterLogEntry } from './types.ts'

const KNOWN_ACTIONS: ReadonlySet<string> = new Set(['建案', '检索', '分析', '撰写', '门禁', '修订', '交付', '归档'])

/** Current `matter_log_append` entry format: timestamp, UTC, action, artifacts, supersedes, approver, changes. */
const STRUCTURED_ENTRY_RE = /^- (\S+) \| UTC \S+ \| (\S+) \| 产物 (.+?) \| 取代 (.+?) \| ([^|]*?) \| (.+)$/u

const LEGACY_ARTIFACT_FIELD_RE = /^(?:产物|artifacts?)\s*[:：]?\s*(.*)$/iu
const LEGACY_SUPERSEDE_FIELD_RE = /^(?:取代|supersedes?)\s*[:：]?\s*(.*)$/iu
const LEGACY_ACTION_FIELD_RE = /^(?:动作|action)\s*[:：]?\s*(\S+)\s*$/iu
const PATH_TOKEN_RE = /\.(?:md|markdown|docx?|pdf|svg|png|jpe?g|tiff?|webp|json|ya?ml|txt|rtf|xlsx?|pptx?|drawio|pdir)$/iu
const ARTIFACT_REF_RE = /^[a-z][a-z0-9_]*@[0-9a-f]{12,64}$/u
const HTTP_TOKEN_RE = /^(?:https?:\/\/|www\.)/iu
const TOKEN_TRIM_RE = /^[`"'(\[（【]+|[`"')\]）】.,，。；;:：]+$/gu
const LIST_MARKER_RE = /^(?:[-*+]|\d+[.)、])\s+/u
const NONE_VALUE = '—'

function fieldPaths(value: string, legacy: boolean): string[] {
  const trimmed = value.trim()
  if (trimmed === NONE_VALUE || trimmed === '') return []
  const parts = legacy ? trimmed.split(/[、；;]/u) : trimmed.split('、')
  return parts.map(path => path.trim()).filter(path => path.length > 0)
}

function extractPathTokens(text: string): string[] {
  const tokens: string[] = []
  for (const raw of text.split(/[\s|、；;]+/u)) {
    const token = raw.replace(TOKEN_TRIM_RE, '')
    if (token === '' || HTTP_TOKEN_RE.test(token)) continue
    if (PATH_TOKEN_RE.test(token) || ARTIFACT_REF_RE.test(token)) tokens.push(token)
  }
  return tokens
}

function parseLegacyLine(line: string): ParsedMatterLogEntry | undefined {
  const content = line.replace(LIST_MARKER_RE, '')
  let action: string | null = null
  let explicit = false
  const artifacts: string[] = []
  const supersedes: string[] = []
  for (const segment of content.split('|')) {
    const clean = segment.trim()
    if (KNOWN_ACTIONS.has(clean)) {
      action = clean
      continue
    }
    const artifactMatch = LEGACY_ARTIFACT_FIELD_RE.exec(clean)
    if (artifactMatch !== null) {
      explicit = true
      artifacts.push(...fieldPaths(artifactMatch[1] as string, true))
      continue
    }
    const supersedeMatch = LEGACY_SUPERSEDE_FIELD_RE.exec(clean)
    if (supersedeMatch !== null) {
      explicit = true
      supersedes.push(...fieldPaths(supersedeMatch[1] as string, true))
      continue
    }
    const actionMatch = LEGACY_ACTION_FIELD_RE.exec(clean)
    if (actionMatch !== null) {
      explicit = true
      action = actionMatch[1] as string
    }
  }
  if (!explicit) {
    artifacts.push(...extractPathTokens(content))
    if (action === null) {
      for (const token of content.split(/[\s|]+/u)) {
        if (KNOWN_ACTIONS.has(token)) {
          action = token
          break
        }
      }
    }
  }
  if (!explicit && action === null && artifacts.length === 0) return undefined
  return { format: 'legacy', action, artifacts, supersedes }
}

/**
 * Parse structured and legacy clue lines from one `_matter-log.md` file without trusting either.
 * @param text - Complete log text decoded as UTF-8.
 * @returns Structured and legacy entries plus unparsed non-heading line count.
 */
export function parseMatterLog(text: string): MatterLogAnalysis {
  const entries: ParsedMatterLogEntry[] = []
  let structuredEntries = 0
  let legacyEntries = 0
  let unparsedLines = 0
  for (const line of text.split(/\r?\n/u)) {
    const structured = STRUCTURED_ENTRY_RE.exec(line)
    if (structured !== null) {
      structuredEntries += 1
      entries.push({
        format: 'structured',
        action: structured[2] as string,
        artifacts: fieldPaths(structured[3] as string, false),
        supersedes: fieldPaths(structured[4] as string, false),
      })
      continue
    }
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const legacy = parseLegacyLine(trimmed)
    if (legacy !== undefined) {
      legacyEntries += 1
      entries.push(legacy)
      continue
    }
    unparsedLines += 1
  }
  return { entries, structuredEntries, legacyEntries, unparsedLines }
}
