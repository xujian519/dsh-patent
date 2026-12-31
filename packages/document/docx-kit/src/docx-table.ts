/**
 * Table projection onto WordprocessingML grid columns. Spanned cells keep
 * their grid position, vertically merged continuations carry a stable marker,
 * and malformed spans or overflowing rows are reported instead of shifting
 * values into the wrong column.
 */

import { firstWordChild, wordAttribute, wordChildren } from './docx-xml.ts'
import { TABLE_CELL_SEPARATOR, type DocxProblem } from './types.ts'
import type { XmlNode } from './xml.ts'
import type { RawLine } from './docx-lines.ts'

const MERGE_CONTINUATION = '^'

/** One table cell mapped onto grid columns. */
interface CellModel {
  /** Projected cell text or continuation marker. */
  readonly text: string
  /** Number of grid columns the cell occupies. */
  readonly span: number
}

/** One table row mapped onto grid columns. */
interface RowModel {
  /** Empty columns before the first cell. */
  readonly gridBefore: number
  /** Empty columns after the last cell. */
  readonly gridAfter: number
  /** Cells in document order. */
  readonly cells: readonly CellModel[]
}

/**
 * Parse one non-negative integer Word attribute.
 * @param node - the element holding the attribute.
 * @param name - the attribute name.
 * @param fallback - value used when absent or invalid.
 * @returns the parsed value or fallback.
 */
function wordInteger(node: XmlNode | undefined, name: string, fallback: number): number {
  if (node === undefined) return fallback
  const value = wordAttribute(node, name)
  if (value === undefined || !/^\d+$/u.test(value)) return fallback
  return Number(value)
}

/**
 * Parse the row properties needed for grid mapping.
 * @param row - the `w:tr` element.
 * @returns grid offset fields; a deleted or moved-from row returns `undefined`.
 */
function rowProperties(row: XmlNode): { readonly gridBefore: number; readonly gridAfter: number } | undefined {
  const properties = firstWordChild(row, 'trPr')
  if (properties === undefined) return { gridBefore: 0, gridAfter: 0 }
  if (firstWordChild(properties, 'del') !== undefined || firstWordChild(properties, 'moveFrom') !== undefined) return undefined
  return {
    gridBefore: wordInteger(firstWordChild(properties, 'gridBefore'), 'val', 0),
    gridAfter: wordInteger(firstWordChild(properties, 'gridAfter'), 'val', 0),
  }
}

/**
 * Parse one table cell's grid span and vertical merge state.
 * @param cell - the `w:tc` element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @returns the cell model.
 */
function cellModel(cell: XmlNode, problems: DocxProblem[], part: string, cellTextOf: (cell: XmlNode) => string): CellModel {
  const properties = firstWordChild(cell, 'tcPr')
  const spanNode = properties === undefined ? undefined : firstWordChild(properties, 'gridSpan')
  const rawSpan = spanNode === undefined ? undefined : wordAttribute(spanNode, 'val')
  let span = 1
  if (rawSpan !== undefined) {
    if (/^[1-9]\d*$/u.test(rawSpan)) {
      span = Number(rawSpan)
    } else {
      problems.push({
        code: 'invalid-structure',
        part,
        detail: `table gridSpan "${rawSpan}" is not a positive integer`,
      })
    }
  }
  const merge = properties === undefined ? undefined : firstWordChild(properties, 'vMerge')
  if (merge !== undefined && wordAttribute(merge, 'val') !== 'restart') {
    return { text: MERGE_CONTINUATION, span }
  }
  return { text: cellTextOf(cell), span }
}

/**
 * Parse one table's rows and project them onto its grid columns.
 * @param table - the `w:tbl` element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @param lines - projected lines to append to.
 */
export function pushTable(
  table: XmlNode,
  problems: DocxProblem[],
  part: string,
  cellTextOf: (cell: XmlNode) => string,
  lines: RawLine[],
): void {
  const rows: RowModel[] = []
  for (const row of wordChildren(table, 'tr')) {
    const properties = rowProperties(row)
    if (properties === undefined) continue
    const cells = wordChildren(row, 'tc').map(cell => cellModel(cell, problems, part, cellTextOf))
    if (cells.length === 0) continue
    rows.push({ ...properties, cells })
  }
  const grid = firstWordChild(table, 'tblGrid')
  let columns = grid === undefined ? 0 : wordChildren(grid, 'gridCol').length
  if (columns === 0) {
    for (const row of rows) {
      const width = row.gridBefore + row.gridAfter + row.cells.reduce((total, cell) => total + cell.span, 0)
      if (width > columns) columns = width
    }
  }
  for (const row of rows) {
    const cells = Array.from({ length: columns }, () => '')
    let cursor = row.gridBefore
    if (cursor > columns) {
      problems.push({
        code: 'invalid-structure',
        part,
        detail: `table row gridBefore ${String(row.gridBefore)} exceeds ${String(columns)} grid columns`,
      })
    }
    for (const cell of row.cells) {
      if (cursor < columns) cells[cursor] = cell.text
      if (cursor + cell.span > columns) {
        problems.push({
          code: 'invalid-structure',
          part,
          detail: `table row cell span exceeds ${String(columns)} grid columns`,
        })
      }
      cursor += cell.span
    }
    if (row.gridBefore + row.gridAfter + row.cells.reduce((total, cell) => total + cell.span, 0) > columns) {
      problems.push({
        code: 'invalid-structure',
        part,
        detail: `table row is wider than ${String(columns)} grid columns`,
      })
    }
    lines.push({
      text: `| ${cells.join(TABLE_CELL_SEPARATOR)} |`,
      headingLevel: undefined,
      kind: 'table',
      mergeNext: false,
    })
  }
}
