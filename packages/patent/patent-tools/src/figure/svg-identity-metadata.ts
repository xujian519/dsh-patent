/**
 * 关联标识的第二路径：根 `<metadata>` 映射表。
 *
 * 文字转路径会把承载标号的 `<text>` 换成 `<path>`，元素上的 `data-dsh-*` 随之丢失；
 * 不同 Inkscape 版本也可能丢弃未知属性。转换前把同一组身份写成根 `<metadata>`
 * 行（owner、view、groupId），转换后即可回读，关联不依赖字体轮廓元素。
 *
 * 每行复用 {@link svgIdentityAttributes} 的属性名与序列化规则，行本身用
 * `data-dsh-identity="map"` 与图号证据区分。元素属性与映射表同现时，同一
 * `data-dsh-entity` 的字段必须逐项相同，否则抛 `SvgIdentityError('identity_mismatch')`。
 * @module @deepseek-ai/dsh-patent-tools/figure/svg-identity-metadata
 */

import { insertRootElement } from './svg-caption-metadata.ts'
import {
  SvgIdentityError,
  svgIdentityAttributes,
  svgOpenTagEnd,
  unescapeXmlAttribute,
} from './svg-identity.ts'
import type { SvgIdentityRecord } from './svg-identity.ts'

/** 映射表行的标记属性：值本身不承载信息，只用于与图号证据区分。 */
const RECORD_MARKER = 'data-dsh-identity="map"'

/** 映射表行元素；成对写法也覆盖，便于读取外部文件。 */
const IDENTITY_METADATA = /<metadata\b[^>]*\bdata-dsh-identity\s*=\s*(?:"[^"]*"|'[^']*')[^>]*?(?:\/>|>[\s\S]*?<\/metadata>)/gi

/** 一个开标签的名字与原文。 */
type SvgTag = {
  /** 标签名（可能带命名空间前缀）。 */
  readonly name: string
  /** 从 `<` 到 `>` 的开标签原文。 */
  readonly text: string
}

/**
 * 构造一条映射表行。
 * @param identity - 图元身份。
 * @returns 自闭合的 `<metadata>` 行。
 */
export function svgIdentityMetadataElement(identity: SvgIdentityRecord): string {
  return `<metadata ${RECORD_MARKER}${svgIdentityAttributes(identity)}/>`
}

/**
 * 比较两个身份是否逐项相同。
 * @param left - 身份一。
 * @param right - 身份二。
 * @returns 类别、id、视图与组 id 全部相同时 true。
 */
export function sameSvgIdentity(left: SvgIdentityRecord, right: SvgIdentityRecord): boolean {
  return svgIdentityAttributes(left) === svgIdentityAttributes(right)
}

/**
 * 删除全部映射表行，保留图号证据与其它 `<metadata>`。
 * @param svg - SVG 文本。
 * @returns 不含映射表行的文本。
 */
export function stripSvgIdentityMetadata(svg: string): string {
  return svg.replace(IDENTITY_METADATA, '')
}

/**
 * 读取映射表行。
 * @param svg - SVG 文本。
 * @returns 按文档顺序排列的身份；没有映射表时为空数组。
 * @throws SvgIdentityError 行内字段自相矛盾或缺少 `data-dsh-entity` 时。
 */
export function findSvgIdentityMetadata(svg: string): readonly SvgIdentityRecord[] {
  const records: SvgIdentityRecord[] = []
  for (const tag of svgOpenTags(svg)) {
    if (tag.name !== 'metadata') continue
    const attributes = readAttributes(tag.text)
    if (attributes['data-dsh-identity'] === undefined) continue
    const identity = identityFromAttributes(attributes)
    if (identity === undefined) {
      throw new SvgIdentityError('identity_mismatch', '关联映射表行缺少 data-dsh-entity')
    }
    records.push(identity)
  }
  return records
}

/**
 * 读取直接写在图元上的关联属性。
 * @param svg - SVG 文本。
 * @returns 按文档顺序排列的身份；没有关联属性时为空数组。
 * @throws SvgIdentityError 标注两项与实体不一致时。
 */
export function findSvgElementIdentities(svg: string): readonly SvgIdentityRecord[] {
  const found: SvgIdentityRecord[] = []
  for (const tag of svgOpenTags(svg)) {
    if (tag.name === 'metadata') continue
    const identity = identityFromAttributes(readAttributes(tag.text))
    if (identity !== undefined) found.push(identity)
  }
  return found
}

/**
 * 读取两路关联标识并校验一致性。
 *
 * 元素属性优先，映射表补齐文字转路径后丢失的记录；同一 `data-dsh-entity` 在两路
 * 中类别、视图或组 id 任一不同即抛出，调用方不得择一放行。
 * @param svg - SVG 文本。
 * @returns 去重后的身份集合。
 * @throws SvgIdentityError 两路不一致或字段自相矛盾时。
 */
export function readSvgIdentities(svg: string): readonly SvgIdentityRecord[] {
  const merged = new Map<string, SvgIdentityRecord>()
  for (const identity of [...findSvgElementIdentities(svg), ...findSvgIdentityMetadata(svg)]) {
    const existing = merged.get(identity.id)
    if (existing === undefined) {
      merged.set(identity.id, identity)
      continue
    }
    if (!sameSvgIdentity(existing, identity)) {
      throw new SvgIdentityError(
        'identity_mismatch',
        `关联标识 ${identity.id} 的元素属性与根 <metadata> 映射表不一致`,
      )
    }
  }
  return [...merged.values()]
}

/**
 * 重写根 `<metadata>` 映射表：先删除旧行，再按给定身份逐行插入。
 * @param svg - SVG 文本。
 * @param identities - 要保留的身份；空数组只删除旧行。
 * @returns 写入映射表后的文本。
 */
export function insertSvgIdentityMetadata(
  svg: string,
  identities: readonly SvgIdentityRecord[],
): string {
  const stripped = stripSvgIdentityMetadata(svg)
  if (identities.length === 0) return stripped
  return insertRootElement(stripped, identities.map(svgIdentityMetadataElement).join('\n  '))
}

/**
 * 枚举 SVG 里的开标签；注释整段跳过，避免示例文本被当成图元。
 * @param svg - SVG 文本。
 * @returns 按文档顺序排列的开标签。
 */
function svgOpenTags(svg: string): readonly SvgTag[] {
  const content = svg.replace(/<!--[\s\S]*?-->/g, '')
  const tags: SvgTag[] = []
  const start = /<([A-Za-z_][\w:.-]*)/g
  let match: RegExpExecArray | null
  while ((match = start.exec(content)) !== null) {
    const end = svgOpenTagEnd(content.slice(match.index))
    if (end === undefined) break
    tags.push({
      name: match[1] as string,
      text: content.slice(match.index, match.index + end + 1),
    })
    start.lastIndex = match.index + end + 1
  }
  return tags
}

/**
 * 读取开标签上的带引号属性。
 * @param tag - 开标签原文。
 * @returns 属性名到反转义值的映射。
 */
function readAttributes(tag: string): Readonly<Record<string, string>> {
  const attributes: Record<string, string> = {}
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(tag)) !== null) {
    // 两个引号分支必有其一命中；索引签名在 noUncheckedIndexedAccess 下仍标为可缺省。
    attributes[match[1] as string] = unescapeXmlAttribute((match[2] ?? match[3]) as string)
  }
  return attributes
}

/**
 * 从属性里还原身份，并校验标注两项的派生规则。
 * @param attributes - 开标签属性。
 * @returns 身份；没有 `data-dsh-entity` 时 undefined。
 * @throws SvgIdentityError 标注标识与实体不一致、标注缺组 id，或非标注 owner 带组 id 时。
 */
function identityFromAttributes(
  attributes: Readonly<Record<string, string>>,
): SvgIdentityRecord | undefined {
  const id = attributes['data-dsh-entity']
  if (id === undefined) return undefined
  const annotation = attributes['data-dsh-annotation']
  const groupId = attributes['data-annotation-id']
  const viewId = attributes['data-dsh-view']
  if (annotation !== undefined) {
    if (annotation !== id) {
      throw new SvgIdentityError(
        'identity_mismatch',
        `关联标识 ${id} 的 data-dsh-annotation 与 data-dsh-entity 不一致`,
      )
    }
    if (groupId === undefined) {
      throw new SvgIdentityError('identity_mismatch', `标注标识 ${id} 缺少 data-annotation-id`)
    }
    return { kind: 'annotation', id, groupId, ...(viewId === undefined ? {} : { viewId }) }
  }
  if (groupId !== undefined) {
    throw new SvgIdentityError(
      'identity_mismatch',
      `图元 ${id} 不是标注 owner，却带有 data-annotation-id`,
    )
  }
  return { kind: 'component', id, ...(viewId === undefined ? {} : { viewId }) }
}
