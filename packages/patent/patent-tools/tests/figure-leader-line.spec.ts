import { describe, expect, it } from 'vitest'
import { annotateSvgWithLeaderLines } from '../src/figure/leader-line.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { resolveLeaderOptions } from '../src/tool/figure-render-plan.ts'

type AnnotateOptions = NonNullable<Parameters<typeof annotateSvgWithLeaderLines>[2]>

/**
 * 既有用例锁定 `orthogonal-first` 的历史放置顺序；斜向优先由文件末尾的
 * 专项用例覆盖，避免两种顺序的坐标断言互相干扰。
 * @param svgText - 输入 SVG。
 * @param references - 参考标号。
 * @param options - 允许用例覆盖的净距与外推参数。
 * @returns 标注结果。
 */
function annotateLegacy(
  svgText: string,
  references: Parameters<typeof annotateSvgWithLeaderLines>[1],
  options: AnnotateOptions = {},
) {
  return annotateSvgWithLeaderLines(svgText, references, { ...options, geometry: 'orthogonal-first' })
}

/**
 * 引线几何：坐标帧（组平移）、图内线条避让（边路径/箭头/边标签）与画布扩边。
 * fixture 与真实 dot/WASM 输出同构：`<g class="graph" transform=…>` 包裹
 * `<g class="node">`（title + polygon + text）与 `<g class="edge">`。
 */

/** 生成一个节点组（points 为组坐标系的轮廓）。 */
function node(id: string, label: string, points: string): string {
  return [
    `<g id="node-${id}" class="node">`,
    `<title>${id}</title>`,
    `<polygon fill="none" stroke="black" points="${points}"/>`,
    `<text text-anchor="middle" x="80" y="-24" font-family="Helvetica" font-size="10.00">${label}</text>`,
    '</g>',
  ].join('\n')
}

/** 生成一个边组（内容由调用方给出）。 */
function edge(id: string, body: string): string {
  return [`<g id="edge-${id}" class="edge">`, `<title>${id}</title>`, body, '</g>'].join('\n')
}

/** 组装 SVG：root 为根元素开标签，body 为图内容，transform 为外层组变换（缺省无外层组）。 */
function document(root: string, body: string, transform?: string): string {
  const inner = transform === undefined
    ? body
    : `<g id="graph0" class="graph" transform="${transform}">\n${body}\n</g>`
  return `${root}\n${inner}\n</svg>`
}

/** 真实 dot 输出的根元素（viewBox 即布局加约 4pt 边距）。 */
const ROOT_GRAPHVIZ = '<svg width="200pt" height="100pt" viewBox="0.00 0.00 200.00 100.00" xmlns="http://www.w3.org/2000/svg">'

/** Graphviz 15 的外层组变换（恒等 scale/rotate + 平移）。 */
const GRAPHVIZ_FRAME = 'scale(1 1) rotate(0) translate(4 66)'

describe('annotateSvgWithLeaderLines 标号匹配', () => {
  it('同时命中短名与长名时按最长 label 匹配（与内嵌标注同一判据）', () => {
    const svg = document(ROOT_GRAPHVIZ, [
      node('a', '支架', '0,-44 0,-12 60,-12 60,-44'),
      node('b', '支架座', '100,-44 100,-12 160,-12 160,-44'),
    ].join('\n'), GRAPHVIZ_FRAME)
    const { svg: out, warnings } = annotateLegacy(svg, [
      { label: '支架', numeral: '1' },
      { label: '支架座', numeral: '2' },
    ])
    expect(warnings).toEqual([])
    // 节点 a 命中「支架」(1)；节点 b 命中更长的「支架座」(2)，不被短名截走。
    expect(out).toContain('data-dsh-entity="annotation-a-1-numeral"')
    expect(out).toContain('data-dsh-entity="annotation-b-2-numeral"')
  })
})

describe('annotateSvgWithLeaderLines 坐标帧', () => {
  it('节点组坐标经外层组平移换算：引线落在节点轮廓上而不是偏移一个组平移', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      node('a', '传感器', '0,-44 0,-12 60,-12 60,-44'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    // 组坐标右边缘 60 经 translate(4 66) 换算为根坐标 64；中线 y=-28 → 38。
    expect(out).toContain('<line x1="64" y1="38" x2="74" y2="38"')
    expect(out).toContain('<text x="77" y="41.5"')
    // 引线标 role，复核的净距判定据此跳过引线本身。
    expect(out).toContain('data-dsh-role="leader"')
    expect(out).toContain('stroke="none"')
    // 部件身份写在既有节点组上，标号与引线共享组 id。
    expect(out).toContain('<g id="node-a" class="node" data-dsh-entity="a">')
    expect(out).toContain('data-dsh-entity="annotation-a-100-leader" data-dsh-annotation="annotation-a-100-leader" data-annotation-id="annotation-a-100"')
    expect(out).toContain('data-dsh-entity="annotation-a-100-numeral" data-dsh-annotation="annotation-a-100-numeral" data-annotation-id="annotation-a-100"')
  })

  it('多层组平移累加，且左上越界时画布外移', () => {
    const svg = document(
      '<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">',
      `<g transform="translate(4 6)">\n${node('a', '传感器', '0,-44 0,-12 40,-12 40,-44')}\n</g>`,
      'translate(10 20)',
    )
    const { svg: out } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    // 组坐标右边缘 40 → 根 54；中线 y=-28 → -28+6+20 = -2；标号框顶到 -8，越出画布上边界。
    expect(out).toContain('<line x1="54" y1="-2" x2="64" y2="-2"')
    expect(out).toContain('viewBox="0 -11.5 200 111.5"')
  })

  it('matrix 形式的纯平移被接受，缩放/旋转/斜切退化为内嵌标号并告警', () => {
    const accepted = [
      'matrix(1 0 0 1 5 6)',
      'translate()',
      'translate(4)',
      'translate(4 6)',
      'scale(1 1)',
      'rotate(0)',
    ]
    for (const transform of accepted) {
      const svg = document(ROOT_GRAPHVIZ, node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'), transform)
      const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
      // 接受纯平移：不退化为内嵌（画布扩边告警与本用例无关，节点在画布上方属正常扩边）。
      expect(warnings.filter(w => w.includes('已内嵌')), transform).toEqual([])
      expect(out, transform).toContain('<line ')
    }
    const degraded = ['scale(2 2)', 'rotate(45)', 'rotate(0 5 5)', 'skewX(10)', 'matrix(2 0 0 2 0 0)', 'matrix(1 0 0 1 0)', 'translate(a b)']
    for (const transform of degraded) {
      const svg = document(ROOT_GRAPHVIZ, node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'), transform)
      const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
      expect(warnings, transform).toEqual(['节点 "a" 所在组的坐标含缩放/旋转，标号 100 已内嵌'])
      expect(out, transform).not.toContain('<line ')
      expect(out, transform).toContain('传感器 (100)')
    }
  })
})

describe('annotateSvgWithLeaderLines 图内线条避让', () => {
  it('右向候选与出边共线时改走左侧，引线不压在连接线上', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        // 出边自右边缘中线向右延伸，与右向候选引线共线。
        edge('a-b', '<path fill="none" stroke="black" d="M120,-28C130,-28 150,-28 170,-28"/>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="44" y1="38" x2="34" y2="38"')
    expect(out).not.toContain('<line x1="124"')
  })

  it('箭头多边形占据右向位置时改走左侧', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        edge('b-a', '<polygon fill="black" stroke="black" points="120,-29 130,-29 130,-27 120,-27"/>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="44" y1="38" x2="34" y2="38"')
  })

  it('穿过标号框的边线使该方向不可用（左右皆被占时改走上向）', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        // 左邻节点挡住左向候选。
        node('b', '邻件', '0,-44 0,-12 36,-12 36,-44'),
        // 竖直线段穿过右向标号框（根坐标 x=144，框为 137-157），不碰引线线段。
        edge('a-b', '<path fill="none" stroke="black" d="M140,-70C140,-60 140,-40 140,-10"/>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="84" y1="22" x2="84" y2="12"')
  })

  it('边标签文本框按锚点估算并参与避让，缺坐标的标签忽略', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        // 中间锚点标签压在右向标号框上。
        edge('a-b', '<text text-anchor="middle" x="145" y="-24" font-size="10.00">信号</text>'),
        // 末端锚点标签与缺坐标标签：前者参与避让，后者忽略。
        edge('b-c', '<text text-anchor="end" x="200" y="-24" font-size="10.00">结果</text>\n<text text-anchor="middle">无坐标</text>'),
        // 无 font-size、起始锚点的非 CJK 标签：按窄字宽估算。
        edge('c-d', '<text text-anchor="start" x="190" y="-18">data flow</text>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).not.toContain('<line x1="124"')
  })

  it('边路径的 L 段与多段 C 均参与避让，非法路径不再作为障碍', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        // L 段与两段 C：都在右向引线走廊上。
        edge('a-b', '<path fill="none" stroke="black" d="M120,-28L130,-28 140,-28"/>'),
        edge('a-c', '<path fill="none" stroke="black" d="M120,-28C125,-28 130,-28 135,-28 140,-28 145,-28 150,-28"/>'),
        // 以下路径无法解析（缺命令/缺数值/数值非法），不产生障碍。
        edge('a-d', '<path fill="none" stroke="black" d="M 1"/>'),
        edge('a-e', '<path fill="none" stroke="black" d="M x,y C 1,2 3,4 5,6"/>'),
        edge('a-f', '<path fill="none" stroke="black" d="L 1,-10"/>'),
        edge('a-g', '<path fill="none" stroke="black" d="M 0,-10 C 1,2 3"/>'),
        edge('a-h', '<path fill="none" stroke="black" d="C 1,2 3,4 5,6"/>'),
        edge('a-i', '<path fill="none" stroke="black" d="m 0 -10 c 1 1 2 2 3 3"/>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="44" y1="38" x2="34" y2="38"')
  })

  it('含缩放的组内的边不参与避让（坐标不可换算）', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        `<g transform="scale(2 2)">\n${edge('a-b', '<path fill="none" stroke="black" d="M120,-28C130,-28 150,-28 170,-28"/>')}\n</g>`,
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    // 不可换算的边不构成障碍：右向候选仍可用。
    expect(out).toContain('<line x1="124" y1="38" x2="134" y2="38"')
  })
})

describe('annotateSvgWithLeaderLines 画布扩展', () => {
  /** 节点右边缘在根坐标 144（组 140 + 平移 4），右向标号框必然越出 150pt 画布。 */
  const tightBody = node('a', '传感器', '40,-44 40,-12 140,-12 140,-44')

  it('根元素仅有 viewBox 时只改写 viewBox，不新增尺寸属性', () => {
    const svg = document('<svg viewBox="0 0 150 60" xmlns="http://www.w3.org/2000/svg">', tightBody, GRAPHVIZ_FRAME)
    const { svg: out } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(out).toContain('viewBox="0 0 179 60"')
    expect(out).toContain('<svg viewBox="0 0 179 60" xmlns="http://www.w3.org/2000/svg">')
  })

  it('无 viewBox 时按 width/height（含长度单位换算）合成等价视口并改写为 px', () => {
    const svg = document('<svg width="150pt" height="60pt" xmlns="http://www.w3.org/2000/svg">', tightBody, GRAPHVIZ_FRAME)
    const { svg: out } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    // 150pt=200px、60pt=80px：右向标号框到 177px 未越界，画布保持原样。
    expect(out).toContain('<svg width="150pt" height="60pt"')
    expect(out).not.toContain('viewBox')
    const wider = document('<svg width="150pt" height="60pt" xmlns="http://www.w3.org/2000/svg">', node('a', '传感器', '40,-44 40,-12 190,-12 190,-44'), GRAPHVIZ_FRAME)
    const { svg: grown } = annotateLegacy(wider, [{ label: '传感器', numeral: '100' }])
    expect(grown).toContain('viewBox="0 0 229 80"')
    expect(grown).toContain('width="229px"')
    expect(grown).toContain('height="80px"')
  })

  it('尺寸无法换算（百分比/单值/非法 viewBox）时跳过扩边，图面其余部分照旧', () => {
    for (const root of [
      '<svg width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">',
      '<svg width="300" xmlns="http://www.w3.org/2000/svg">',
      '<svg viewBox="0 0 150" xmlns="http://www.w3.org/2000/svg">',
      '<svg viewBox="0 0 0 60" xmlns="http://www.w3.org/2000/svg">',
      '<svg viewBox="a b c d" xmlns="http://www.w3.org/2000/svg">',
    ]) {
      const svg = document(root, tightBody, GRAPHVIZ_FRAME)
      const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
      expect(warnings, root).toEqual([])
      expect(out, root).toContain('<line ')
      expect(out, root).toContain(root)
    }
  })

  it('有 viewBox 但尺寸单位不可换算时只改写 viewBox', () => {
    const root = '<svg width="100%" height="60pt" viewBox="0 0 150 60" xmlns="http://www.w3.org/2000/svg">'
    const svg = document(root, tightBody, GRAPHVIZ_FRAME)
    const { svg: out } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(out).toContain('viewBox="0 0 179 60"')
    expect(out).toContain('width="100%"')
    expect(out).toContain('height="60pt"')
  })

  it('多余的 </g> 不影响放置（解析容错）', () => {
    const svg = `<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">\n</g>\n<g id="graph0" class="graph" transform="translate(4 66)">\n${tightBody}\n</g>\n</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="144" y1="38" x2="154" y2="38"')
  })
})

describe('annotateSvgWithLeaderLines 字宽与 scale 归一', () => {
  /** 单节点组（可指定 font-size），points 为组坐标系轮廓。 */
  function sizedNode(label: string, points: string, fontSize: string): string {
    return [
      '<g id="node1" class="node">',
      '<title>a</title>',
      `<polygon fill="none" stroke="black" points="${points}"/>`,
      `<text text-anchor="middle" x="30" y="-24" font-size="${fontSize}">${label}</text>`,
      '</g>',
    ].join('\n')
  }

  it('标号 font-size 实读节点文本：字号 20 时 scale=2，引线间隙同比放大到 20', () => {
    const svg = document(
      '<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg">',
      sizedNode('传感器', '0,-44 0,-12 60,-12 60,-44', '20.00'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    // 右边缘根坐标 64，scale=median(20)/10=2 → gap=20，引线到 84；标号 font-size 实读为 20。
    expect(out).toContain('<line x1="64" y1="38" x2="84" y2="38"')
    expect(out).toContain('font-size="20"')
  })

  it('两节点字号中位决定 scale（偶数取均值）：font 10 与 30 → scale 2 → gap 20', () => {
    const svg = `<svg viewBox="0 0 600 200" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="0,0 0,40 60,40 60,0"/><text text-anchor="middle" x="30" y="24" font-size="10.00">甲</text></g>
<g id="node2" class="node"><title>b</title><polygon fill="none" stroke="black" points="400,0 400,40 460,40 460,0"/><text text-anchor="middle" x="430" y="24" font-size="30.00">乙</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '甲', numeral: '10' }, { label: '乙', numeral: '20' }])
    expect(warnings).toEqual([])
    // median(10,30)=20 → scale 2 → gap 20：甲右边缘 60 → 80（甲自身 font-size 10 只影响标号框）。
    expect(out).toContain('<line x1="60" y1="20" x2="80" y2="20"')
  })

  it('节点 font-size 非法（0）回退基线 10：scale=1、gap=10', () => {
    const svg = document(
      '<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg">',
      sizedNode('传感器', '0,-44 0,-12 60,-12 60,-44', '0'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="64" y1="38" x2="74" y2="38"')
  })

  it('无节点组时 scale 回退 1，仅报未命中', () => {
    const { svg, warnings } = annotateLegacy(
      '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"></svg>',
      [{ label: '甲', numeral: '10' }],
    )
    expect(warnings).toEqual(['参考 "甲" 未命中任何节点'])
    expect(svg).not.toContain('<line ')
  })
})

describe('annotateSvgWithLeaderLines 斜向二次扫描', () => {
  it('正交四向被邻节点占满时改走斜向锚点，不退化为内嵌', () => {
    // core 四边被墙堵住，但顶墙只覆盖左半（x≤80），右上角点 (100,50) 的 45° 斜向逃逸通道畅通。
    const svg = `<svg viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>core</title><polygon fill="none" stroke="black" points="50,50 50,100 100,100 100,50"/><text text-anchor="middle" x="75" y="79" font-size="10.00">主控板</text></g>
<g id="node2" class="node"><title>wall-r</title><polygon fill="none" stroke="black" points="105,60 105,90 140,90 140,60"/><text text-anchor="middle" x="122" y="79" font-size="10.00">右墙</text></g>
<g id="node3" class="node"><title>wall-l</title><polygon fill="none" stroke="black" points="10,60 10,90 45,90 45,60"/><text text-anchor="middle" x="27" y="79" font-size="10.00">左墙</text></g>
<g id="node4" class="node"><title>wall-t</title><polygon fill="none" stroke="black" points="40,10 40,45 80,45 80,10"/><text text-anchor="middle" x="60" y="29" font-size="10.00">顶墙</text></g>
<g id="node5" class="node"><title>wall-b</title><polygon fill="none" stroke="black" points="40,105 40,140 110,140 110,105"/><text text-anchor="middle" x="75" y="129" font-size="10.00">底墙</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主控板', numeral: '10' }])
    expect(warnings).toEqual([])
    // 右上斜向：自角点 (100,50) 沿 45° 外向 gap*√½≈7.1 → (107.1,42.9)。
    expect(out).toContain('<line x1="100" y1="50" x2="107.1" y2="42.9"')
    expect(out).not.toContain('主控板 (10)')
  })
})

describe('annotateSvgWithLeaderLines 线段相交的端点与共线情形', () => {
  /** 单节点 + 一条边路径：路径坐标在组坐标系（GRAPHVIZ_FRAME 平移 (4 66)）。 */
  function scenario(pathD: string): string {
    return document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        edge('a-b', `<path fill="none" stroke="black" d="${pathD}"/>`),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
  }

  it('穿越引线（真交叉）、端点落在引线上、引线端点落在障碍线上都使候选不可用', () => {
    const paths = [
      // 真交叉：竖直线穿过右向引线（根坐标 x=129，y 26–46）。
      'M125,-40 L125,-20',
      // 障碍终点落在引线上（根坐标 131,38）。
      'M127,-34 L127,-28',
      // 引线起点落在障碍线上（根坐标 124,38）。
      'M120,-34 L120,-20',
      // 引线终点落在障碍线上（根坐标 134,38）。
      'M130,-34 L130,-20',
      // 障碍起点落在引线起点上。
      'M120,-28 L120,-20',
    ]
    for (const pathD of paths) {
      const { svg: out, warnings } = annotateLegacy(scenario(pathD), [{ label: '传感器', numeral: '100' }])
      expect(warnings, pathD).toEqual([])
      expect(out, pathD).toContain('<line ')
      expect(out, pathD).not.toContain('<line x1="124" y1="38" x2="134" y2="38"')
    }
  })

  it('边标签缺坐标、非数值坐标与空 polygon 不产生障碍，也不阻断放置', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '传感器', '40,-44 40,-12 120,-12 120,-44'),
        edge('bad-text', '<text x="NaN" y="-24" font-size="10.00">忽略</text>'),
        edge('no-anchor', '<text x="145" y="-24" font-size="10.00">信号</text>'),
        edge('empty-poly', '<polygon fill="black" points=""/>'),
        edge('bad-poly', '<polygon fill="black" points="a,b c,d"/>'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line ')
  })
})

describe('annotateSvgWithLeaderLines 节点组结构边界', () => {
  it('空 polygon、非数值 polygon 与缺 ry 的 ellipse 都按「缺少形状轮廓」内嵌', () => {
    const svg = `<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg">
<g class="node"><title>a</title><polygon points=""/><text x="10" y="20" font-size="10">甲</text></g>
<g class="node"><title>b</title><polygon points="a,b c,d"/><text x="100" y="20" font-size="10">乙</text></g>
<g class="node"><title>c</title><ellipse cx="200" cy="20" rx="10"/><text x="200" y="20" font-size="10">丙</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [
      { label: '甲', numeral: '10' },
      { label: '乙', numeral: '20' },
      { label: '丙', numeral: '30' },
    ])
    expect(out).toContain('甲 (10)')
    expect(out).toContain('乙 (20)')
    expect(out).toContain('丙 (30)')
    expect(warnings.every(warning => warning.includes('缺少形状轮廓'))).toBe(true)
  })

  it('节点有多个 text 时只用第一个的 font-size 归一 scale，text-anchor 缺省按 start', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      '<g class="node"><title>a</title><polygon points="40,-44 40,-12 120,-12 120,-44"/><text x="80" y="-24" font-size="10.00">传感器</text><text x="80" y="-14" font-size="30.00">副标</text></g>',
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(warnings).toEqual([])
    // scale 取首个 text 的 10（不是 30）：gap 10，右向引线自根坐标 124 到 134。
    expect(out).toContain('<line x1="124" y1="38" x2="134" y2="38"')
  })

  it('节点组没有 title 时照常放置，标题只在退化告警里使用', () => {
    const svg = `<svg viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg">
<g class="node"><polygon points="10,10 10,40 60,40 60,10"/><text x="35" y="30" font-size="10">无标题</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '无标题', numeral: '7' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line ')
  })

  it('最后文本含 tspan 时标号插在 </tspan> 之前', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      '<g class="node"><title>a</title><polygon points="40,-44 40,-12 120,-12 120,-44"/><text x="80" y="-24" font-size="10.00"><tspan>传感器</tspan></text></g>',
      'scale(2 2)',
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }])
    expect(out).toContain('<tspan>传感器 (100)</tspan>')
    expect(warnings).toEqual(['节点 "a" 所在组的坐标含缩放/旋转，标号 100 已内嵌'])
  })

  it('下方候选使标号越出画布底边时向下扩边', () => {
    const wall = (id: string, points: string): string => `<g class="node"><title>${id}</title><polygon points="${points}"/><text x="0" y="0" font-size="10">墙</text></g>`
    const svg = `<svg viewBox="0 0 100 90" xmlns="http://www.w3.org/2000/svg">
<g class="node"><title>a</title><polygon points="30,20 30,80 50,80 50,20"/><text x="40" y="50" font-size="10">核心</text></g>
${wall('right', '55,10 55,90 90,90 90,10')}
${wall('left', '0,10 0,90 25,90 25,10')}
${wall('top', '25,0 25,15 55,15 55,0')}
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '核心', numeral: '10' }])
    expect(warnings).toEqual([])
    expect(out).toContain('viewBox="0 0 100 100.7"')
  })
})

describe('annotateSvgWithLeaderLines 真实轮廓锚点', () => {
  it('平行四边形右向锚点落在斜边上，不悬空于包围盒右侧', () => {
    const svg = `<svg width="200mm" height="100mm" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>p</title><polygon fill="none" stroke="black" points="56,22 136,22 116,78 36,78"/><text text-anchor="middle" x="86" y="54" font-size="10.00">主板</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }])
    expect(warnings).toEqual([])
    // 中线 y=50 处右斜边 x=126（包围盒右侧为 136）；引线从真实边出发，不悬空。
    expect(out).toContain('<line x1="126" y1="50" x2="146" y2="50"')
    expect(out).toContain('<text x="149" y="53.5"')
  })

  it('菱形斜向锚点落在真实斜边上，而非包围盒角点', () => {
    const svg = `<svg viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>core</title><polygon fill="none" stroke="black" points="100,30 150,80 100,130 50,80"/><text text-anchor="middle" x="100" y="84" font-size="10.00">主控板</text></g>
<g id="node2" class="node"><title>wall-r</title><polygon fill="none" stroke="black" points="155,70 155,90 190,90 190,70"/><text text-anchor="middle" x="172" y="84" font-size="10.00">右墙</text></g>
<g id="node3" class="node"><title>wall-l</title><polygon fill="none" stroke="black" points="20,70 20,90 32,90 32,70"/><text text-anchor="middle" x="26" y="84" font-size="10.00">左墙</text></g>
<g id="node4" class="node"><title>wall-t</title><polygon fill="none" stroke="black" points="90,20 90,25 120,25 120,20"/><text text-anchor="middle" x="105" y="18" font-size="10.00">顶墙</text></g>
<g id="node5" class="node"><title>wall-b</title><polygon fill="none" stroke="black" points="90,135 90,140 120,140 120,135"/><text text-anchor="middle" x="105" y="149" font-size="10.00">底墙</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主控板', numeral: '10' }])
    expect(warnings).toEqual([])
    // 右上 45° 与上右边交于 (125,55)，沿 45° 外向 gap*√½≈7.1 → (132.1,47.9)。
    expect(out).toContain('<line x1="125" y1="55" x2="132.1" y2="47.9"')
    expect(out).not.toContain('主控板 (10)')
  })

  it('椭圆按解析轮廓取锚点；退化椭圆按缺少轮廓内嵌', () => {
    const ellipse = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>e</title><ellipse cx="50" cy="50" rx="30" ry="20"/><text text-anchor="middle" x="50" y="54" font-size="10.00">圆盘</text></g>
</svg>`
    const annotated = annotateLegacy(ellipse, [{ label: '圆盘', numeral: '10' }])
    expect(annotated.warnings).toEqual([])
    expect(annotated.svg).toContain('<line x1="80" y1="50" x2="90" y2="50"')

    const degenerate = `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>y</title><ellipse cx="50" cy="50" rx="0" ry="20"/><text x="50" y="54" font-size="10.00">退化</text></g>
</svg>`
    const embedded = annotateLegacy(degenerate, [{ label: '退化', numeral: '10' }])
    expect(embedded.warnings).toHaveLength(1)
    expect(embedded.warnings[0]).toContain('缺少形状轮廓')
  })

  it.each(['diagonal-first', 'orthogonal-first'] as const)(
    '轮廓求交失败时不回退包围盒（%s）：标号记入 not_assessed 并内嵌',
    (geometry) => {
      // 交叉四边形：包围盒中心 (6,5) 出发的八个候选方向都不与任何轮廓边相交，
      // 且四个包围盒角点都不是顶点（角点捷径不生效）。
      const svg = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>d</title><polygon fill="none" points="0,6 12,4 10,2 2,8"/><text x="6" y="5" font-size="10.00">退化线</text></g>
</svg>`
      const result = annotateSvgWithLeaderLines(svg, [{ label: '退化线', numeral: '10' }], { geometry })
      expect(result.notAssessed).toEqual([{ node: 'd', numeral: '10', reason: '轮廓求交失败' }])
      expect(result.warnings).toHaveLength(1)
      expect(result.warnings[0]).toContain('标号 10 未评估（not_assessed）')
      expect(result.svg).not.toContain('<g id="leader-lines">')
      expect(result.svg).toContain('退化线 (10)')
    },
  )

  it('部分候选方向求交失败时仍用可命中的轮廓边放置引线', () => {
    // L 形凹轮廓：包围盒中心在缺口里，向右/向下的射线不穿过任何轮廓边。
    const svg = `<svg width="200mm" height="200mm" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>L</title><polygon fill="none" points="0,0 100,0 100,20 20,20 20,100 0,100"/><text x="50" y="50" font-size="10.00">L件</text></g>
</svg>`
    const result = annotateLegacy(svg, [{ label: 'L件', numeral: '10' }])
    expect(result.notAssessed).toEqual([])
    expect(result.svg).toContain('<g id="leader-lines">')
  })

  it('根元素声明零尺寸时无法换算毫米，净距与外推关闭但标注照常', () => {
    const svg = `<svg width="0pt" height="0pt" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text x="50" y="54" font-size="10.00">主板</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }])
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="70" y1="50" x2="80" y2="50"')
  })
})

describe('annotateSvgWithLeaderLines 净距与外推', () => {
  it('净距不足时放弃该方向；关闭净距时仍用基准位置', () => {
    const svg = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text x="50" y="54" font-size="10.00">主板</text></g>
<g id="node2" class="node"><title>b</title><polygon fill="none" stroke="black" points="78,57 78,70 90,70 90,57"/><text x="84" y="68" font-size="10.00">相邻件</text></g>
</svg>`
    const zero = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], { clearanceMm: 0 })
    expect(zero.warnings).toEqual([])
    expect(zero.svg).toContain('<line x1="70" y1="50" x2="80" y2="50"')

    // 6 毫米净距下右侧标号贴近相邻件（零重叠但净距不足），改走左侧。
    const spaced = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], { clearanceMm: 6 })
    expect(spaced.warnings).toEqual([])
    expect(spaced.svg).not.toContain('<line x1="70" y1="50" x2="80" y2="50"')
    expect(spaced.svg).toContain('<line x1="30" y1="50" x2="20" y2="50"')
  })

  it('方向冲突时按步长逐级外推，净距满足后采用外推位置', () => {
    const svg = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text x="50" y="54" font-size="10.00">主板</text></g>
<g id="node2" class="node"><title>sliver</title><polygon fill="none" stroke="black" points="85,51 85,53 90,53 90,51"/><text x="87" y="55" font-size="10.00">薄片</text></g>
<g id="node3" class="node"><title>left</title><polygon fill="none" stroke="black" points="10,40 10,60 20,60 20,40"/><text x="15" y="54" font-size="10.00">左挡</text></g>
<g id="node4" class="node"><title>top</title><polygon fill="none" stroke="black" points="40,20 40,35 60,35 60,20"/><text x="50" y="31" font-size="10.00">上挡</text></g>
<g id="node5" class="node"><title>bottom</title><polygon fill="none" stroke="black" points="40,65 40,85 60,85 60,65"/><text x="50" y="78" font-size="10.00">下挡</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], {
      clearanceMm: 0.5,
      pushStepMm: 2,
      pushLimitMm: 30,
    })
    expect(warnings).toEqual([])
    // 基准右侧标号压到薄片；外推 8 毫米后标号离开薄片，引线止于 88。
    expect(out).toContain('<line x1="70" y1="50" x2="88" y2="50"')
    expect(out).toContain('<text x="91" y="53.5"')
  })

  it('外推步长或上限为 0 时只尝试基准位置', () => {
    const svg = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text x="50" y="54" font-size="10.00">主板</text></g>
<g id="node2" class="node"><title>sliver</title><polygon fill="none" stroke="black" points="85,51 85,53 90,53 90,51"/><text x="87" y="55" font-size="10.00">薄片</text></g>
<g id="node3" class="node"><title>left</title><polygon fill="none" stroke="black" points="10,40 10,60 20,60 20,40"/><text x="15" y="54" font-size="10.00">左挡</text></g>
<g id="node4" class="node"><title>top</title><polygon fill="none" stroke="black" points="40,20 40,35 60,35 60,20"/><text x="50" y="31" font-size="10.00">上挡</text></g>
<g id="node5" class="node"><title>bottom</title><polygon fill="none" stroke="black" points="40,65 40,85 60,85 60,65"/><text x="50" y="78" font-size="10.00">下挡</text></g>
</svg>`
    for (const options of [{ pushStepMm: 0 }, { pushStepMm: 2, pushLimitMm: 0 }]) {
      const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], options)
      expect(warnings).toEqual([])
      // 不进入外推：四向基准均冲突，改用斜向基准锚点 (70,40) → (77.1,32.9)。
      expect(out).toContain('<line x1="70" y1="40" x2="77.1" y2="32.9"')
    }
  })
})

describe('annotateSvgWithLeaderLines 斜向优先', () => {
  const BODY = node('a', '传感器', '40,-44 40,-12 120,-12 120,-44')

  /** 提取第一条引线的端点。 */
  function firstLeader(svgText: string): [number, number, number, number] {
    const match = /<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"[^>]*data-dsh-role="leader"/.exec(svgText)
    expect(match).not.toBeNull()
    return [Number(match?.[1]), Number(match?.[2]), Number(match?.[3]), Number(match?.[4])]
  }

  it('默认斜向优先：无遮挡节点的引线不与水平或垂直轴重合', () => {
    const { svg: out, warnings } = annotateSvgWithLeaderLines(
      document(ROOT_GRAPHVIZ, BODY, GRAPHVIZ_FRAME),
      [{ label: '传感器', numeral: '100' }],
    )
    expect(warnings).toEqual([])
    const [x1, y1, x2, y2] = firstLeader(out)
    expect(x1).not.toBe(x2)
    expect(y1).not.toBe(y2)
    const degrees = Math.abs((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI)
    expect(Math.min(degrees, 180 - degrees)).toBeGreaterThanOrEqual(15)
  })

  it('四个斜向都被图线占用时回退正交并汇总提示', () => {
    // 四条横线分别横穿右上、左上、右下、左下四条 45° 射线；正交走廊不在这些线上。
    // 节点组经 translate(4 66) 换算，横线按组坐标写在斜向射线的中点上（根坐标 y=18.5/57.5）。
    const blockers = [
      edge('ne', '<path fill="none" stroke="black" d="M114,-47.5L136,-47.5"/>'),
      edge('nw', '<path fill="none" stroke="black" d="M24,-47.5L48,-47.5"/>'),
      edge('se', '<path fill="none" stroke="black" d="M114,-8.5L136,-8.5"/>'),
      edge('sw', '<path fill="none" stroke="black" d="M24,-8.5L48,-8.5"/>'),
    ].join('\n')
    const { svg: out, warnings } = annotateSvgWithLeaderLines(
      document(ROOT_GRAPHVIZ, [BODY, blockers].join('\n'), GRAPHVIZ_FRAME),
      [{ label: '传感器', numeral: '100' }],
    )
    expect(warnings).toEqual(['引线几何：1 个节点的斜向位置均被占用，已回退为正交引线'])
    const [x1, y1, x2, y2] = firstLeader(out)
    expect(x1 === x2 || y1 === y2).toBe(true)
  })

  it('斜向与正交都没有空间时退化为内嵌标号', () => {
    const crowded = `<svg viewBox="0 0 150 150" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>core</title><polygon fill="none" stroke="black" points="50,50 50,100 100,100 100,50"/><text text-anchor="middle" x="75" y="79" font-size="10.00">主控板</text></g>
<g id="node2" class="node"><title>wall-r</title><polygon fill="none" stroke="black" points="95,60 95,90 140,90 140,60"/><text text-anchor="middle" x="117" y="79" font-size="10.00">右墙</text></g>
<g id="node3" class="node"><title>wall-l</title><polygon fill="none" stroke="black" points="5,60 5,90 45,90 45,60"/><text text-anchor="middle" x="25" y="79" font-size="10.00">左墙</text></g>
<g id="node4" class="node"><title>wall-t</title><polygon fill="none" stroke="black" points="40,5 40,45 110,45 110,5"/><text text-anchor="middle" x="75" y="29" font-size="10.00">顶墙</text></g>
<g id="node5" class="node"><title>wall-b</title><polygon fill="none" stroke="black" points="40,105 40,145 110,145 110,105"/><text text-anchor="middle" x="75" y="129" font-size="10.00">底墙</text></g>
</svg>`
    const { svg: out, warnings } = annotateSvgWithLeaderLines(crowded, [{ label: '主控板', numeral: '10' }])
    expect(out).not.toContain('<line ')
    expect(out).toContain('主控板 (10)')
    expect(warnings).toEqual(['节点 "core" 周边无引线空间，标号 10 已内嵌'])
    // 回退到历史正交优先后，斜向二次扫描同样失败，仍走内嵌。
    const legacy = annotateSvgWithLeaderLines(crowded, [{ label: '主控板', numeral: '10' }], { geometry: 'orthogonal-first' })
    expect(legacy.svg).not.toContain('<line ')
    expect(legacy.svg).toContain('主控板 (10)')
    expect(legacy.warnings).toEqual(['节点 "core" 周边无引线空间，标号 10 已内嵌'])
  })
})

describe('annotateSvgWithLeaderLines 源图毫米标号净距', () => {
  const MM_ROOT = '<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">'
  const node = [
    '<g id="node1" class="node">',
    '<title>a</title>',
    '<polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/>',
    '<text text-anchor="middle" x="50" y="52" font-size="4.00">主板</text>',
    '</g>',
  ].join('\n')

  it.each(['1', '10', '100'])('标号 %s 的引线端到文字框边落在 1.0 ± 0.2 毫米', (numeral) => {
    const svg = `${MM_ROOT}\n${node}\n</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral }], { labelGapMm: 1 })
    expect(warnings).toEqual([])
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.labelGaps).toHaveLength(1)
    expect(report.labelGaps[0]?.text).toBe(numeral)
    expect(report.labelGaps[0]?.gapMm).toBeCloseTo(1, 6)
  })

  it('斜向标号也按配置净距放置，文字框以引线端为中心', () => {
    const svg = `<svg width="300mm" height="200mm" viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>core</title><polygon fill="none" stroke="black" points="100,30 150,80 100,130 50,80"/><text text-anchor="middle" x="100" y="84" font-size="10.00">主控板</text></g>
<g id="node2" class="node"><title>wall-r</title><polygon fill="none" stroke="black" points="155,70 155,90 190,90 190,70"/><text text-anchor="middle" x="172" y="84" font-size="10.00">右墙</text></g>
<g id="node3" class="node"><title>wall-l</title><polygon fill="none" stroke="black" points="20,70 20,90 32,90 32,70"/><text text-anchor="middle" x="26" y="84" font-size="10.00">左墙</text></g>
<g id="node4" class="node"><title>wall-t</title><polygon fill="none" stroke="black" points="90,20 90,25 120,25 120,20"/><text text-anchor="middle" x="105" y="18" font-size="10.00">顶墙</text></g>
<g id="node5" class="node"><title>wall-b</title><polygon fill="none" stroke="black" points="90,135 90,140 120,140 120,135"/><text text-anchor="middle" x="105" y="149" font-size="10.00">底墙</text></g>
</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主控板', numeral: '10' }], { labelGapMm: 1 })
    expect(warnings).toEqual([])
    expect(out).not.toContain('主控板 (10)')
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.labelGaps[0]?.gapMm).toBeCloseTo(1, 6)
  })

  it('画布尺寸不可知或净距非法时退回字号比例', () => {
    const svg = `<svg width="0pt" height="0pt" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<g id="node1" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text x="50" y="54" font-size="10.00">主板</text></g>
</svg>`
    for (const labelGapMm of [1, -1, Number.NaN]) {
      const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], { labelGapMm })
      expect(warnings, String(labelGapMm)).toEqual([])
      expect(out, String(labelGapMm)).toContain('<text x="83" y="53.5"')
    }
  })

  it('宿主配置经 resolveLeaderOptions 进入放置，量测仍为配置净距', () => {
    const svg = `${MM_ROOT}\n${node}\n</svg>`
    const options = resolveLeaderOptions({ leaderLabelGapMm: 1 }, 'block_diagram')
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '主板', numeral: '10' }], options)
    expect(warnings).toEqual([])
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.labelGaps[0]?.gapMm).toBeCloseTo(1, 6)
  })

  it('下向标号的文字框按净距外移，引线端到框边仍为配置值', () => {
    const walls = [
      '<g class="node"><title>right</title><polygon points="55,10 55,90 90,90 90,10"/><text x="72" y="50" font-size="4">右墙</text></g>',
      '<g class="node"><title>left</title><polygon points="0,10 0,90 25,90 25,10"/><text x="12" y="50" font-size="4">左墙</text></g>',
      '<g class="node"><title>top</title><polygon points="25,0 25,15 55,15 55,0"/><text x="40" y="8" font-size="4">顶墙</text></g>',
    ].join('\n')
    const core = '<g class="node"><title>a</title><polygon points="30,20 30,80 50,80 50,20"/><text x="40" y="46" font-size="4">核心</text></g>'
    const svg = `${MM_ROOT}\n${core}\n${walls}\n</svg>`
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '核心', numeral: '10' }], { labelGapMm: 1 })
    expect(warnings).toEqual([])
    expect(out).toContain('<line x1="40" y1="80" x2="40" y2="85"')
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.labelGaps[0]?.text).toBe('10')
    expect(report.labelGaps[0]?.gapMm).toBeCloseTo(1, 6)
  })
})

describe('annotateSvgWithLeaderLines 关联标识', () => {
  it('两个节点使用同一标号时各自成组，组内引线与标号共享 annotation-id', () => {
    const svg = document(
      ROOT_GRAPHVIZ,
      [
        node('a', '壳体', '0,-44 0,-12 40,-12 40,-44'),
        node('b', '壳体', '100,-44 100,-12 140,-12 140,-44'),
      ].join('\n'),
      GRAPHVIZ_FRAME,
    )
    const { svg: out, warnings } = annotateLegacy(svg, [{ label: '壳体', numeral: '100' }])
    expect(warnings).toEqual([])
    const groups = [...out.matchAll(/data-annotation-id="([^"]+)"/g)].map(match => match[1])
    expect([...new Set(groups)].sort()).toEqual(['annotation-a-100', 'annotation-b-100'])
    expect(groups).toHaveLength(4)
    expect(out).toContain('data-dsh-entity="annotation-a-100-leader" data-dsh-annotation="annotation-a-100-leader" data-annotation-id="annotation-a-100"')
    expect(out).toContain('data-dsh-entity="annotation-b-100-numeral" data-dsh-annotation="annotation-b-100-numeral" data-annotation-id="annotation-b-100"')
  })

  it('重复标注同一 SVG 不重复写部件身份，也不累积引线组', () => {
    const svg = document(ROOT_GRAPHVIZ, node('a', '传感器', '0,-44 0,-12 60,-12 60,-44'), GRAPHVIZ_FRAME)
    const first = annotateLegacy(svg, [{ label: '传感器', numeral: '100' }]).svg
    const second = annotateLegacy(first, [{ label: '传感器', numeral: '100' }]).svg
    expect(first.match(/data-dsh-entity="a"/g)).toHaveLength(1)
    expect(second.match(/data-dsh-entity="a"/g)).toHaveLength(1)
    expect(second.match(/id="leader-lines"/g)).toHaveLength(1)
    expect(second.match(/data-annotation-id="annotation-a-100"/g)).toHaveLength(2)
  })

  it('标号中的引号按属性转义，组 id 仍逐字一致', () => {
    const svg = document(ROOT_GRAPHVIZ, node('ab', '壳体', '0,-44 0,-12 60,-12 60,-44'), GRAPHVIZ_FRAME)
    const { svg: out } = annotateLegacy(svg, [{ label: '壳体', numeral: '1"2' }])
    expect(out).toContain('data-dsh-entity="ab"')
    const groupId = 'annotation-ab-1&quot;2'
    expect(out).toContain(`data-dsh-entity="${groupId}-leader" data-dsh-annotation="${groupId}-leader" data-annotation-id="${groupId}"`)
    expect(out).toContain(`data-dsh-entity="${groupId}-numeral" data-dsh-annotation="${groupId}-numeral" data-annotation-id="${groupId}"`)
  })
})

describe('annotateSvgWithLeaderLines 折线与基准线', () => {
  const MM_ROOT = '<svg width="300mm" height="200mm" viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg">'

  it('bend: single 输出指向段与运行段，净距只量测一次', () => {
    const svg = `${MM_ROOT}
<g id="node-a" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text text-anchor="middle" x="50" y="52" font-size="10.00">主板</text></g>
</svg>`
    const { svg: out, warnings } = annotateSvgWithLeaderLines(svg, [{ label: '主板', numeral: '10' }], {
      bend: 'single',
      labelGapMm: 1,
    })
    expect(warnings).toEqual([])
    expect(out).toContain('data-dsh-leader-part="point"')
    expect(out).toContain('data-dsh-leader-part="run"')
    expect(out).toContain('data-dsh-entity="annotation-a-10-leader-run"')
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.findings.filter(finding => finding.check === 'leader-angle')).toEqual([])
    expect(report.labelGaps).toHaveLength(1)
    expect(report.labelGaps[0]?.gapMm).toBeCloseTo(1, 6)
  })

  it('折线引线重复标注只保留一份引线组', () => {
    const svg = `${MM_ROOT}
<g id="node-a" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text text-anchor="middle" x="50" y="52" font-size="10.00">主板</text></g>
</svg>`
    const first = annotateSvgWithLeaderLines(svg, [{ label: '主板', numeral: '10' }], { bend: 'single' })
    const second = annotateSvgWithLeaderLines(first.svg, [{ label: '主板', numeral: '10' }], { bend: 'single' })
    expect(second.svg.match(/data-dsh-leader-part="point"/g)).toHaveLength(1)
    expect(second.svg.match(/data-dsh-leader-part="run"/g)).toHaveLength(1)
  })

  it('baseline: column 把同组标号对齐到同一 x，并沿基准线折返', () => {
    const svg = `${MM_ROOT}
<g id="node-a" class="node"><title>a</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text text-anchor="middle" x="50" y="52" font-size="10.00">主板</text></g>
<g id="node-b" class="node"><title>b</title><polygon fill="none" stroke="black" points="80,54 80,62 120,62 120,54"/><text text-anchor="middle" x="100" y="60" font-size="10.00">副板</text></g>
</svg>`
    const { svg: out, warnings } = annotateSvgWithLeaderLines(svg, [
      { label: '主板', numeral: '10' },
      { label: '副板', numeral: '11' },
    ], { baseline: 'column', labelGapMm: 1 })
    expect(warnings).toEqual([])
    expect(out.match(/<text[^>]* x="131"/g)).toHaveLength(2)
    expect(out).toContain('data-dsh-leader-part="run"')
    expect(out).toContain('data-dsh-leader-baseline="true"')
    const report = checkFigureRendering(out, { labelGapMm: 1, labelGapToleranceMm: 0.2 })
    expect(report.findings.filter(finding => finding.check === 'label-gap')).toEqual([])
    expect(report.findings.filter(finding => finding.check === 'leader-angle')).toEqual([])
    expect(report.labelGaps).toHaveLength(2)
    expect(report.labelGaps.every(measurement => Math.abs(measurement.gapMm - 1) < 0.2)).toBe(true)
  })

  it('基准线组四侧都排不下时回退单目标候选并告警', () => {
    const svg = `<svg width="200mm" height="120mm" viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg">
<g id="node-core" class="node"><title>core</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text text-anchor="middle" x="50" y="52" font-size="10.00">主板</text></g>
<g id="node-left" class="node"><title>wall-left</title><polygon fill="none" stroke="black" points="0,45 0,55 19,55 19,45"/><text text-anchor="middle" x="10" y="52" font-size="10.00">左墙</text></g>
<g id="node-top" class="node"><title>wall-top</title><polygon fill="none" stroke="black" points="40,15 40,28 60,28 60,15"/><text text-anchor="middle" x="50" y="23" font-size="10.00">顶墙</text></g>
<g id="node-bottom" class="node"><title>wall-bottom</title><polygon fill="none" stroke="black" points="40,72 40,85 60,85 60,72"/><text text-anchor="middle" x="50" y="80" font-size="10.00">底墙</text></g>
<g id="edge-block" class="edge"><title>block</title><path fill="none" stroke="black" d="M75,45 L75,55"/></g>
</svg>`
    const { svg: out, warnings } = annotateSvgWithLeaderLines(svg, [{ label: '主板', numeral: '10' }], {
      baseline: 'column',
    })
    expect(warnings).toEqual(['引线基准线：1 个标号未能排入共享基准线，已回退单目标候选'])
    expect(out).toContain('data-dsh-role="leader"')
    expect(out).not.toContain('data-dsh-leader-baseline="true"')
  })

  it('正交方向全被占时适配器在第二阶段改用斜向引线', () => {
    const svg = `<svg width="200mm" height="120mm" viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg">
<g id="node-core" class="node"><title>core</title><polygon fill="none" stroke="black" points="30,40 30,60 70,60 70,40"/><text text-anchor="middle" x="50" y="52" font-size="10.00">主板</text></g>
<g id="node-right" class="node"><title>wall-right</title><polygon fill="none" stroke="black" points="80,40 80,60 100,60 100,40"/><text text-anchor="middle" x="90" y="52" font-size="10.00">右墙</text></g>
<g id="node-left" class="node"><title>wall-left</title><polygon fill="none" stroke="black" points="-20,40 -20,60 18,60 18,40"/><text text-anchor="middle" x="-1" y="52" font-size="10.00">左墙</text></g>
<g id="node-top" class="node"><title>wall-top</title><polygon fill="none" stroke="black" points="40,15 40,28 60,28 60,15"/><text text-anchor="middle" x="50" y="23" font-size="10.00">顶墙</text></g>
<g id="node-bottom" class="node"><title>wall-bottom</title><polygon fill="none" stroke="black" points="40,70 40,85 60,85 60,70"/><text text-anchor="middle" x="50" y="80" font-size="10.00">底墙</text></g>
</svg>`
    const { svg: out, warnings } = annotateSvgWithLeaderLines(svg, [{ label: '主板', numeral: '10' }], {
      geometry: 'orthogonal-first',
    })
    expect(warnings).toEqual([])
    expect(out).not.toContain('主板 (10)')
    const line = /<line x1="([0-9.]+)" y1="([0-9.]+)" x2="([0-9.]+)" y2="([0-9.]+)"/.exec(out)
    expect(line).not.toBeNull()
    expect(line?.[1]).not.toBe(line?.[3])
    expect(line?.[2]).not.toBe(line?.[4])
  })

  it('共用基准线上的运行段共线重叠不算引线交叉，跨基准线仍报', () => {
    const shared = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<line x1="50" y1="10" x2="50" y2="40" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="a"/>
<line x1="50" y1="20" x2="50" y2="50" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="b"/>
</svg>`
    const sharedReport = checkFigureRendering(shared)
    expect(sharedReport.findings.filter(finding => finding.check === 'leader-crossing')).toEqual([])
    const sharedHorizontal = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<line x1="10" y1="50" x2="40" y2="50" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="a"/>
<line x1="20" y1="50" x2="60" y2="50" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="b"/>
</svg>`
    expect(checkFigureRendering(sharedHorizontal).findings.filter(finding => finding.check === 'leader-crossing')).toEqual([])
    const crossing = `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<line x1="50" y1="10" x2="50" y2="40" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="a"/>
<line x1="30" y1="30" x2="70" y2="30" stroke="black" data-dsh-role="leader" data-dsh-leader-part="run" data-annotation-id="b"/>
</svg>`
    const crossingReport = checkFigureRendering(crossing)
    expect(crossingReport.findings.filter(finding => finding.check === 'leader-crossing')).toHaveLength(1)
  })

  it('共享基准线的指向段不做轴线偏离判定，普通水平引线仍报', () => {
    const line = (extra: string): string => `<svg width="100mm" height="100mm" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
<line x1="30" y1="50" x2="80" y2="50" stroke="black" data-dsh-role="leader"${extra}/>
</svg>`
    const marked = checkFigureRendering(line(' data-dsh-leader-baseline="true"'))
    expect(marked.findings.filter(finding => finding.check === 'leader-angle')).toEqual([])
    const plain = checkFigureRendering(line(''))
    expect(plain.findings.filter(finding => finding.check === 'leader-angle')).toHaveLength(1)
  })
})

describe('resolveLeaderOptions', () => {
  it('部署配置的标号净距按字段透传，未配置时不出现', () => {
    expect(resolveLeaderOptions({}, 'flowchart')).toEqual({
      clearanceMm: 1.5,
      pushStepMm: 2,
      pushLimitMm: 30,
      geometry: 'diagonal-first',
      bend: 'none',
      baseline: 'none',
    })
    expect(resolveLeaderOptions({ leaderLabelGapMm: 1 }, 'flowchart'))
      .toEqual({
        clearanceMm: 1.5,
        labelGapMm: 1,
        pushStepMm: 2,
        pushLimitMm: 30,
        geometry: 'diagonal-first',
        bend: 'none',
        baseline: 'none',
      })
    expect(resolveLeaderOptions({ leaderClearanceMm: 2, leaderPushStepMm: 3, leaderPushLimitMm: 20 }, 'block_diagram'))
      .toEqual({
        clearanceMm: 2,
        pushStepMm: 3,
        pushLimitMm: 20,
        geometry: 'diagonal-first',
        bend: 'none',
        baseline: 'none',
      })
    expect(resolveLeaderOptions({ leaderGeometry: 'orthogonal-first' }, 'block_diagram'))
      .toEqual({
        clearanceMm: 0.5,
        pushStepMm: 2,
        pushLimitMm: 30,
        geometry: 'orthogonal-first',
        bend: 'none',
        baseline: 'none',
      })
  })

  it('未知图型回落引线标号档位默认值', () => {
    expect(resolveLeaderOptions({}, 'timeline')).toEqual({
      clearanceMm: 0.5,
      pushStepMm: 2,
      pushLimitMm: 30,
      geometry: 'diagonal-first',
      bend: 'none',
      baseline: 'none',
    })
  })

  it('传入的所级体例把折线与基准线策略带入放置选项', () => {
    const base = resolveDrawingStyle({ office: 'cnipa', typeId: 'software.flow' })
    const style = {
      ...base,
      style: { ...base.style, leader: { ...base.style.leader, bend: 'single' as const, baseline: 'column' as const } },
    }
    expect(resolveLeaderOptions({}, 'block_diagram', style)).toMatchObject({
      bend: 'single',
      baseline: 'column',
    })
  })
})
