/**
 * OPC relationship-part parsing and package path resolution. Footnotes, endnotes,
 * numbering, styles, and altChunk parts are addressed through the main
 * document's `.rels` part rather than guessed file names; duplicate ids and
 * targets escaping the package are reported instead of followed.
 */

import {
  isElement,
  PACKAGE_RELATIONSHIPS_NAMESPACE,
} from './docx-xml.ts'
import { xmlAttribute, type XmlNode } from './xml.ts'
import type { DocxProblem } from './types.ts'

/** One relationship entry of a `.rels` part. */
export interface DocxRelationship {
  /** Relationship id referenced by `r:id`. */
  readonly id: string
  /** Full relationship type URI. */
  readonly type: string
  /** Raw target as stored in the relationship part. */
  readonly target: string
  /** Whether the target is external to the package. */
  readonly external: boolean
}

/** Relationships indexed by id and by the type URI's final segment. */
export interface RelationshipIndex {
  /** Relationships keyed by id. */
  readonly byId: ReadonlyMap<string, DocxRelationship>
  /** Relationships grouped by the last path segment of their type URI. */
  readonly byKind: ReadonlyMap<string, readonly DocxRelationship[]>
}

/**
 * Parse one relationship part.
 * @param name - the relationship part name for diagnostics.
 * @param root - the parsed root element.
 * @param problems - problem list to append to.
 * @returns relationships indexed by id and kind.
 */
export function parseRelationships(name: string, root: XmlNode, problems: DocxProblem[]): RelationshipIndex {
  const byId = new Map<string, DocxRelationship>()
  const byKind = new Map<string, DocxRelationship[]>()
  for (const node of root.children) {
    if (!isElement(node, PACKAGE_RELATIONSHIPS_NAMESPACE, 'Relationship')) continue
    const id = xmlAttribute(node, '', 'Id')
    const type = xmlAttribute(node, '', 'Type')
    const target = xmlAttribute(node, '', 'Target')
    if (id === undefined || type === undefined || target === undefined) {
      problems.push({ code: 'invalid-structure', part: name, detail: 'a relationship lacks Id, Type, or Target' })
      continue
    }
    if (byId.has(id)) {
      problems.push({ code: 'invalid-reference', part: name, detail: `relationship id "${id}" is declared more than once` })
      continue
    }
    const relationship: DocxRelationship = {
      id,
      type,
      target,
      external: xmlAttribute(node, '', 'TargetMode') === 'External',
    }
    byId.set(id, relationship)
    const kind = type.slice(type.lastIndexOf('/') + 1)
    const list = byKind.get(kind)
    if (list === undefined) byKind.set(kind, [relationship])
    else list.push(relationship)
  }
  return { byId, byKind }
}

/**
 * Resolve a relationship target relative to one source part.
 * @param sourcePart - the part holding the relationship.
 * @param target - the raw target string.
 * @returns the normalized package part name, or `undefined` when it escapes the package.
 */
export function resolveRelationshipTarget(sourcePart: string, target: string): string | undefined {
  const base = sourcePart.slice(0, sourcePart.lastIndexOf('/') + 1)
  const combined = target.startsWith('/') ? target.slice(1) : base + target
  const segments: string[] = []
  for (const segment of combined.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return undefined
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length === 0 ? undefined : segments.join('/')
}

/**
 * Read the single relationship of one kind, reporting duplicates and external targets.
 * @param index - parsed relationships.
 * @param kind - relationship kind (final URI segment).
 * @param part - the `.rels` part name for diagnostics.
 * @param problems - problem list to append to.
 * @returns the resolved relationship, or `undefined` when absent or ambiguous.
 */
export function singleRelationship(
  index: RelationshipIndex,
  kind: string,
  part: string,
  problems: DocxProblem[],
): DocxRelationship | undefined {
  const list = index.byKind.get(kind)
  if (list === undefined || list.length === 0) return undefined
  if (list.length > 1) {
    problems.push({
      code: 'invalid-reference',
      part,
      detail: `the package declares ${String(list.length)} "${kind}" relationships`,
    })
    return undefined
  }
  const relationship = list[0] as DocxRelationship
  if (relationship.external) {
    problems.push({
      code: 'invalid-reference',
      part,
      detail: `the "${kind}" relationship targets an external resource`,
    })
    return undefined
  }
  return relationship
}
