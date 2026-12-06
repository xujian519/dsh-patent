import { describe, expect, it } from 'vitest'
import {
  findSvgElementIdentities,
  findSvgIdentityMetadata,
  insertSvgIdentityMetadata,
  readSvgIdentities,
  sameSvgIdentity,
  stripSvgIdentityMetadata,
  svgIdentityMetadataElement,
} from '../src/figure/svg-identity-metadata.ts'

/** 带根元素的 SVG 外壳；行插入落点是根开标签之后。 */
const ROOT = '<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="20mm">'

/** 部件身份（带视图）。 */
const COMPONENT = { kind: 'component', id: 'a', viewId: 'v1' } as const

/** 标号身份：与引线共享组 id。 */
const NUMERAL = {
  kind: 'annotation',
  id: 'annotation-a-100-numeral',
  groupId: 'annotation-a-100',
} as const

describe('svg-identity-metadata', () => {
  it('构造映射表行，复用图元属性名', () => {
    expect(svgIdentityMetadataElement(COMPONENT))
      .toBe('<metadata data-dsh-identity="map" data-dsh-entity="a" data-dsh-view="v1"/>')
    expect(svgIdentityMetadataElement(NUMERAL))
      .toBe('<metadata data-dsh-identity="map" data-dsh-entity="annotation-a-100-numeral" data-dsh-annotation="annotation-a-100-numeral" data-annotation-id="annotation-a-100"/>')
  })

  it('读取直接写在图元上的身份，跳过图号证据与非图元标签', () => {
    const svg = [
      ROOT,
      '  <metadata data-dsh-caption="图1"/>',
      '  <g data-dsh-entity="a" data-dsh-view="v1">',
      '    <line data-dsh-entity="annotation-a-100-leader" data-dsh-annotation="annotation-a-100-leader" data-annotation-id="annotation-a-100"/>',
      '    <text>100</text>',
      '  </g>',
      '</svg>',
    ].join('\n')
    expect(findSvgElementIdentities(svg)).toEqual([
      COMPONENT,
      { kind: 'annotation', id: 'annotation-a-100-leader', groupId: 'annotation-a-100' },
    ])
    expect(findSvgIdentityMetadata(svg)).toEqual([])
  })

  it('读取映射表行：双引号、单引号、成对写法与多行属性都认', () => {
    const svg = [
      ROOT,
      '  <metadata data-dsh-identity="map" data-dsh-entity="a"/>',
      "  <metadata data-dsh-identity='map' data-dsh-entity='annotation-a-100-numeral' data-dsh-annotation='annotation-a-100-numeral' data-annotation-id='annotation-a-100'>说明</metadata>",
      '  <metadata',
      '     data-dsh-identity="map"',
      '     data-dsh-entity="b"',
      '     data-dsh-view="v2" />',
      '  <metadata data-dsh-identity="map" data-dsh-entity="annotation-b-200-leader" data-dsh-annotation="annotation-b-200-leader" data-annotation-id="annotation-b-200" data-dsh-view="v2"/>',
      '  <metadata name="other"/>',
      '</svg>',
    ].join('\n')
    expect(findSvgIdentityMetadata(svg)).toEqual([
      { kind: 'component', id: 'a' },
      NUMERAL,
      { kind: 'component', id: 'b', viewId: 'v2' },
      { kind: 'annotation', id: 'annotation-b-200-leader', groupId: 'annotation-b-200', viewId: 'v2' },
    ])
  })

  it('删除全部映射表行，保留图号证据与其它 metadata', () => {
    const svg = [
      ROOT,
      '  <metadata data-dsh-caption="图1"/>',
      '  <metadata name="keep"/>',
      '  <metadata data-dsh-identity="map" data-dsh-entity="a"/>',
      '  <metadata data-dsh-identity="map" data-dsh-entity="b"></metadata>',
      '</svg>',
    ].join('\n')
    const stripped = stripSvgIdentityMetadata(svg)
    expect(stripped).toContain('data-dsh-caption="图1"')
    expect(stripped).toContain('name="keep"')
    expect(stripped).not.toContain('data-dsh-identity')
  })

  it('插入映射表：落在根开标签之后，重写时先删旧行', () => {
    const svg = `${ROOT}\n  <metadata data-dsh-identity="map" data-dsh-entity="old"/><g/></svg>`
    const written = insertSvgIdentityMetadata(svg, [COMPONENT, NUMERAL])
    expect(written).toContain(`${ROOT}\n  <metadata data-dsh-identity="map" data-dsh-entity="a" data-dsh-view="v1"/>`)
    expect(written).not.toContain('data-dsh-entity="old"')
    expect(written.match(/data-dsh-identity=/g)).toHaveLength(2)
    expect(readSvgIdentities(written)).toEqual([COMPONENT, NUMERAL])
    // 空集合只删除旧行，不留下空 metadata。
    expect(insertSvgIdentityMetadata(svg, [])).not.toContain('data-dsh-identity')
  })

  it('两路一致时去重，不一致时失败', () => {
    const consistent = `${ROOT}<metadata data-dsh-identity="map" data-dsh-entity="a" data-dsh-view="v1"/><g data-dsh-entity="a" data-dsh-view="v1"/></svg>`
    expect(readSvgIdentities(consistent)).toEqual([COMPONENT])
    const conflicting = `${ROOT}<metadata data-dsh-identity="map" data-dsh-entity="a" data-dsh-view="v2"/><g data-dsh-entity="a" data-dsh-view="v1"/></svg>`
    expect(() => readSvgIdentities(conflicting)).toThrow(/元素属性与根 <metadata> 映射表不一致/)
  })

  it('标注标识与实体不一致、标注缺组 id、非标注带组 id 都失败', () => {
    const mismatched = `${ROOT}<g data-dsh-entity="a" data-dsh-annotation="b" data-annotation-id="g"/></svg>`
    expect(() => findSvgElementIdentities(mismatched)).toThrow(/data-dsh-annotation 与 data-dsh-entity 不一致/)
    const missingGroup = `${ROOT}<g data-dsh-entity="a" data-dsh-annotation="a"/></svg>`
    expect(() => findSvgElementIdentities(missingGroup)).toThrow(/缺少 data-annotation-id/)
    const componentWithGroup = `${ROOT}<g data-dsh-entity="a" data-annotation-id="g"/></svg>`
    expect(() => findSvgElementIdentities(componentWithGroup)).toThrow(/不是标注 owner/)
  })

  it('映射表行缺少 data-dsh-entity 时失败', () => {
    expect(() => findSvgIdentityMetadata(`${ROOT}<metadata data-dsh-identity="map"/></svg>`))
      .toThrow(/映射表行缺少 data-dsh-entity/)
  })

  it('注释里的示例图元不算身份；未闭合开标签停止扫描', () => {
    expect(findSvgElementIdentities(`${ROOT}<!-- <g data-dsh-entity="ghost"/> --></svg>`)).toEqual([])
    expect(findSvgElementIdentities(`${ROOT}<g data-dsh-entity="a"`)).toEqual([])
  })

  it('属性值转义后可原样读回', () => {
    const identity = { kind: 'component', id: 'a"<&>\'', viewId: 'v"1' } as const
    const written = `${ROOT}${svgIdentityMetadataElement(identity)}</svg>`
    expect(written).toContain('&quot;')
    expect(readSvgIdentities(written)).toEqual([identity])
    const entities = `${ROOT}<g data-dsh-entity="a&amp;b&lt;c&gt;d&quot;e&apos;f"/></svg>`
    expect(findSvgElementIdentities(entities)).toEqual([{ kind: 'component', id: 'a&b<c>d"e\'f' }])
  })

  it('身份比较覆盖类别、视图与组 id', () => {
    expect(sameSvgIdentity(COMPONENT, { kind: 'component', id: 'a', viewId: 'v1' })).toBe(true)
    expect(sameSvgIdentity(COMPONENT, { kind: 'component', id: 'a', viewId: 'v2' })).toBe(false)
    expect(sameSvgIdentity(NUMERAL, { kind: 'annotation', id: 'annotation-a-100-numeral', groupId: 'other' })).toBe(false)
    expect(sameSvgIdentity(COMPONENT, { kind: 'component', id: 'b' })).toBe(false)
    expect(sameSvgIdentity(NUMERAL, { kind: 'component', id: 'annotation-a-100-numeral' })).toBe(false)
  })

  it('没有关联标识的 SVG 返回空集合', () => {
    expect(readSvgIdentities(`${ROOT}<g/></svg>`)).toEqual([])
  })
})
