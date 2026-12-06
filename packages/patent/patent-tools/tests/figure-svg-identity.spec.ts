import { describe, expect, it } from 'vitest'
import {
  SvgIdentityError,
  escapeXmlAttribute,
  stripSvgIdentityAdditions,
  svgIdentityAttributes,
  withSvgIdentity,
} from '../src/figure/svg-identity.ts'

const countGroups = (text: string): number => text.match(/<g\b/g)?.length ?? 0

describe('svgIdentityAttributes：关联属性序列化', () => {
  it('部件身份只写 data-dsh-entity', () => {
    expect(svgIdentityAttributes({ kind: 'component', id: 'housing' })).toBe(' data-dsh-entity="housing"')
  })

  it('视图内图元另写 data-dsh-view', () => {
    expect(svgIdentityAttributes({ kind: 'component', id: 'shaft', viewId: 'front' }))
      .toBe(' data-dsh-entity="shaft" data-dsh-view="front"')
  })

  it('标注身份写 entity、annotation 与组 id，且 annotation 与 entity 相同', () => {
    const attributes = svgIdentityAttributes({ kind: 'annotation', id: 'label-1', groupId: 'group-1' })
    expect(attributes).toBe(' data-dsh-entity="label-1" data-dsh-annotation="label-1" data-annotation-id="group-1"')
    expect(attributes).not.toMatch(/data-dsh-view/)
  })

  it('标注身份在视图内同时写 data-dsh-view', () => {
    expect(svgIdentityAttributes({ kind: 'annotation', id: 'leader-1', groupId: 'group-1', viewId: 'A-A' }))
      .toBe(' data-dsh-entity="leader-1" data-dsh-view="A-A" data-dsh-annotation="leader-1" data-annotation-id="group-1"')
  })

  it('非 annotation owner 不携带标注属性', () => {
    for (const kind of ['component'] as const) {
      const attributes = svgIdentityAttributes({ kind, id: 'x' })
      expect(attributes).not.toMatch(/data-dsh-annotation|data-annotation-id/)
    }
  })

  it('属性值按 XML 规则转义', () => {
    expect(escapeXmlAttribute('a&b<c>d"e')).toBe('a&amp;b&lt;c&gt;d&quot;e')
    expect(svgIdentityAttributes({ kind: 'component', id: 'a&b<c>"d' }))
      .toBe(' data-dsh-entity="a&amp;b&lt;c&gt;&quot;d"')
  })
})

describe('withSvgIdentity：写进既有图元', () => {
  it('写在既有 <g class="node"> 上，不新增组包装', () => {
    const group = '<g id="node-a" class="node"><title>a</title><polygon points="0,0 10,0 10,10"/></g>'
    const before = countGroups(group)
    const tagged = withSvgIdentity(group, { kind: 'component', id: 'a' })
    expect(tagged).toBe('<g id="node-a" class="node" data-dsh-entity="a"><title>a</title><polygon points="0,0 10,0 10,10"/></g>')
    expect(countGroups(tagged)).toBe(before)
  })

  it('自闭合元素的属性落在斜杠之前', () => {
    const tagged = withSvgIdentity('<line x1="1" y1="2" x2="3" y2="4"/>', {
      kind: 'annotation',
      id: 'leader-1',
      groupId: 'group-1',
    })
    expect(tagged).toBe(
      '<line x1="1" y1="2" x2="3" y2="4" data-dsh-entity="leader-1" data-dsh-annotation="leader-1" data-annotation-id="group-1"/>',
    )
  })

  it('已有同名属性保留原值，重复写入不重复追加', () => {
    const group = '<g class="node" data-dsh-entity="authoritative"><title>a</title></g>'
    const once = withSvgIdentity(group, { kind: 'component', id: 'legacy' })
    expect(once).toBe(group)
    expect(withSvgIdentity(once, { kind: 'component', id: 'legacy' })).toBe(group)
  })

  it('已有 entity 的元素不追加标注属性，避免 annotation 与 entity 不一致', () => {
    const group = '<g class="node" data-dsh-entity="authoritative"><title>a</title></g>'
    expect(withSvgIdentity(group, { kind: 'annotation', id: 'legacy', groupId: 'group-1' })).toBe(group)
  })

  it('已有单引号属性同样视为已存在', () => {
    const group = "<g class='node' data-dsh-entity='authoritative'><title>a</title></g>"
    expect(withSvgIdentity(group, { kind: 'component', id: 'legacy' })).toBe(group)
  })

  it('开标签内引号中的 > 不截断开标签', () => {
    const tagged = withSvgIdentity('<text title="a>b">甲</text>', { kind: 'component', id: 'x' })
    expect(tagged).toBe('<text title="a>b" data-dsh-entity="x">甲</text>')
  })

  it('目标不是 SVG 开标签时抛出定位错误', () => {
    for (const value of ['</g>', '普通文本', '<!-- 注释 -->', '<![CDATA[x]]>', '<g class="node"']) {
      expect(() => withSvgIdentity(value, { kind: 'component', id: 'x' })).toThrow(SvgIdentityError)
    }
    try {
      withSvgIdentity('</g>', { kind: 'component', id: 'x' })
    } catch (error) {
      expect(error).toMatchObject({ name: 'SvgIdentityError', code: 'invalid_element' })
    }
  })
})

describe('stripSvgIdentityAdditions：剥离新增属性与包装', () => {
  it('移除关联属性，保留既有属性与自闭合斜杠', () => {
    const line = '<line x1="1" y1="2" data-dsh-entity="leader-1" data-dsh-annotation="leader-1" data-annotation-id="group-1"/>'
    expect(stripSvgIdentityAdditions(line)).toBe('<line x1="1" y1="2"/>')
  })

  it('单引号属性与多行开标签同样剥离', () => {
    const svg = '<g id="node-a" class=\'node\'\n  data-dsh-entity=\'a\'\n  data-dsh-view=\'front\'>\n</g>'
    expect(stripSvgIdentityAdditions(svg)).toBe('<g id="node-a" class=\'node\'>\n</g>')
  })

  it('展开只承载身份的 <g> 包装，保留其内容与嵌套组', () => {
    const svg = '<svg><g data-dsh-entity="a"><g class="node"><title>a</title></g></g></svg>'
    expect(stripSvgIdentityAdditions(svg)).toBe('<svg><g class="node"><title>a</title></g></svg>')
  })

  it('既有 <g class="node"> 不展开，非关联 data-* 属性保留', () => {
    const svg = '<g class="node" data-dsh-caption="图1" data-dsh-entity-extra="x" data-dsh-entity="a"></g>'
    expect(stripSvgIdentityAdditions(svg)).toBe('<g class="node" data-dsh-caption="图1" data-dsh-entity-extra="x"></g>')
  })

  it('重复剥离结果不变', () => {
    const svg = '<g class="node" data-dsh-entity="a"><text data-annotation-id="g">1</text></g>'
    const once = stripSvgIdentityAdditions(svg)
    expect(stripSvgIdentityAdditions(once)).toBe(once)
    expect(once).toBe('<g class="node"><text>1</text></g>')
  })

  it('布尔属性、无引号值与缺少结束标签时保留原结构', () => {
    expect(stripSvgIdentityAdditions('<g focusable data-dsh-entity="a"></g>')).toBe('<g focusable></g>')
    expect(stripSvgIdentityAdditions('<line x=1 data-dsh-entity="a"/>')).toBe('<line x=1/>')
    expect(stripSvgIdentityAdditions('<g data-dsh-entity="a"')).toBe('<g data-dsh-entity="a"')
    expect(stripSvgIdentityAdditions('<svg><g data-dsh-entity="a">text')).toBe('<svg><g>text')
    expect(stripSvgIdentityAdditions('<svg><g data-dsh-entity="a"></svg>')).toBe('<svg><g></svg>')
    expect(stripSvgIdentityAdditions('<svg><g data-dsh-entity="a">')).toBe('<svg><g>')
    expect(stripSvgIdentityAdditions('<svg><g data-dsh-entity="a">text <')).toBe('<svg><g>text <')
    expect(stripSvgIdentityAdditions('<g focusable>')).toBe('<g focusable>')
    expect(stripSvgIdentityAdditions('<line x = 1/>')).toBe('<line x = 1/>')
    expect(stripSvgIdentityAdditions('<line x= />')).toBe('<line x= />')
    expect(stripSvgIdentityAdditions('<line x=>')).toBe('<line x=>')
  })

  it('展开外层身份包装时跳过自闭合组', () => {
    expect(stripSvgIdentityAdditions('<svg><g data-dsh-entity="a"><g/></g></svg>')).toBe('<svg><g/></svg>')
  })

  it('无属性的空组按包装展开', () => {
    expect(stripSvgIdentityAdditions('<svg><g ></g></svg>')).toBe('<svg></svg>')
  })
})
