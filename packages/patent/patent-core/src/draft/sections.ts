/**
 * 说明书五部分章节切分。
 *
 * 只认 `SPEC_PART_HEADINGS` 里登记的五个标题；标题与其正文按 `SPEC_PART_ORDER`
 * 的固定顺序描述，供草案装配与附图语义抽取共用同一份切分口径。
 */

import { SPEC_PART_HEADINGS, SPEC_PART_ORDER } from './types.ts'
import type { SpecPartId } from './types.ts'

/** One recognized section and the body under its heading. */
export type SpecSectionBody = {
  /** Section name as printed in the heading. */
  name: string
  /** 该标题对应的五部分 id。 */
  partId: SpecPartId
  /** 1-based line of the heading. */
  line: number
  /** Text between this heading and the next heading. */
  body: string
}

/**
 * Split the specification into recognized section bodies.
 * @param text - the specification text.
 * @returns each recognized section with its heading line and body.
 */
export function sectionBodies(text: string): SpecSectionBody[] {
  const lines = text.split('\n')
  const sections: SpecSectionBody[] = []
  for (let index = 0; index < lines.length; index += 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- index is within the array bounds.
    const heading = /^#{1,6}\s*(\S.*)$/.exec(lines[index]!)
    if (heading === null) continue
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the heading pattern always captures the title.
    const name = heading[1]!.trim()
    const partId = SPEC_PART_ORDER.find(candidate => SPEC_PART_HEADINGS[candidate] === name)
    if (partId === undefined) continue
    const body: string[] = []
    let cursor = index + 1
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the loop condition bounds cursor.
    while (cursor < lines.length && !/^#{1,6}\s*\S/.test(lines[cursor]!)) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the loop condition bounds cursor.
      body.push(lines[cursor]!)
      cursor += 1
    }
    sections.push({ name, partId, line: index + 1, body: body.join('\n') })
    index = cursor - 1
  }
  return sections
}
