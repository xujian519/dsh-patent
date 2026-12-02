import { expect, it } from 'vitest'
import { buildTrizCandidateUnits, TRIZ_CANDIDATE_STATUS } from '@deepseek-ai/dsh-patent-core'
import type {
  TrizContradiction,
  TrizMatrixStatus,
  TrizPhysicalContradiction,
  TrizPhysicalDirection,
  TrizPrincipleRef,
  TrizSeparationRef,
} from '../../src/triz/types.ts'

const DEMAND_HIGH = '焊接温度要高以保证熔深'
const DEMAND_LOW = '焊接温度要低以避免热损伤'
const PHYSICAL_EVIDENCE = '焊接温度既要足够高以保证熔深，又要足够低以避免热损伤'

/** 测试用分离原理引用；名称固定以便断言文本。 */
function separation(id: string, name: string): TrizSeparationRef {
  return { id, name, description: `${name}的说明`, signals: [`${name}的信号`] }
}

const FIVE_SEPARATIONS: TrizSeparationRef[] = [
  separation('space', '空间分离'),
  separation('time', '时间分离'),
  separation('condition', '条件分离'),
  separation('direction', '方向分离'),
  separation('system-level', '系统层级分离'),
]

/** 将一条技术矛盾按给定状态与方向装配出来；名称固定以便断言文本。 */
function contradiction(
  id: string,
  matrixStatus: TrizMatrixStatus,
  solutionDirections: string[],
  principles: TrizPrincipleRef[] = [{ number: 15, name: '动态性' }],
  separations: TrizSeparationRef[] = [],
): TrizContradiction {
  return {
    id,
    improving: { number: 3, name: '运动物体长度' },
    worsening: { number: 1, name: '运动物体重量' },
    statement: `${id} 的矛盾表述`,
    evidence: '增大预紧力以提升结构稳定性',
    principles,
    separations,
    matrixStatus,
    solutionDirections,
  }
}

/** 将一条物理矛盾按给定方向装配出来。 */
function physical(
  id: string,
  solutionDirections: TrizPhysicalDirection[],
  separations: TrizSeparationRef[] = FIVE_SEPARATIONS,
): TrizPhysicalContradiction {
  return {
    id,
    parameter: { number: 17, name: '温度' },
    demands: [DEMAND_HIGH, DEMAND_LOW],
    statement: `${id} 的物理矛盾`,
    evidence: PHYSICAL_EVIDENCE,
    separations,
    solutionDirections,
  }
}

it('一条方案方向折一个候选，四要素与来源齐备', () => {
  const build = buildTrizCandidateUnits([
    contradiction('C1', 'recommended', ['把预紧力改为可调分组', '装配工位改双工位'], [
      { number: 15, name: '动态性' },
      { number: 8, name: '均衡性' },
    ]),
  ])

  expect(build.skipped).toEqual([])
  expect(build.units).toHaveLength(2)
  const [first, second] = build.units
  expect(first!.id).toBe('K1')
  expect(second!.id).toBe('K2')
  expect(first!.contradictionId).toBe('C1')
  expect(first!.problem).toBe('C1 的矛盾表述')
  expect(first!.insight).toBe('借助15 动态性、8 均衡性化解「运动物体长度」与「运动物体重量」的取舍')
  expect(first!.effect).toBe('改善运动物体长度，且不以牺牲运动物体重量为代价')
  expect(first!.feature).toBe('把预紧力改为可调分组')
  expect(second!.feature).toBe('装配工位改双工位')
  expect(first!.contradictionEvidence).toBe('增大预紧力以提升结构稳定性')
  expect(first!.status).toBe(TRIZ_CANDIDATE_STATUS)
  expect(first!.principles).toHaveLength(2)
  expect(first!.separations).toEqual([])
})

it('候选编号跨矛盾连续，不按矛盾重新起号', () => {
  const build = buildTrizCandidateUnits([
    contradiction('C1', 'recommended', ['方向甲']),
    contradiction('C2', 'recommended', ['方向乙', '方向丙']),
  ])

  expect(build.units.map(unit => [unit.id, unit.contradictionId, unit.feature]))
    .toEqual([['K1', 'C1', '方向甲'], ['K2', 'C2', '方向乙'], ['K3', 'C2', '方向丙']])
})

it('物理矛盾选定合法分离原理 → 一条方向一个候选', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [{ text: '预热后快速升温', separationId: 'time' }]),
  ])

  expect(build.skipped).toEqual([])
  expect(build.units).toHaveLength(1)
  const unit = build.units[0]!
  expect(unit.id).toBe('K1')
  expect(unit.contradictionId).toBe('P1')
  expect(unit.problem).toBe('P1 的物理矛盾')
  expect(unit.insight).toBe(`借助「时间分离」化解「温度」的「${DEMAND_HIGH}」与「${DEMAND_LOW}」冲突`)
  expect(unit.feature).toBe('预热后快速升温')
  expect(unit.effect).toBe(`按「时间分离」分别满足「${DEMAND_HIGH}」与「${DEMAND_LOW}」，不取固定折中`)
  expect(unit.principles).toEqual([])
  expect(unit.separations.map(entry => entry.id)).toEqual(['time'])
  expect(unit.contradictionEvidence).toBe(PHYSICAL_EVIDENCE)
  expect(unit.status).toBe(TRIZ_CANDIDATE_STATUS)
})

it('物理矛盾未选定分离原理 → 不折候选，只计入 skipped', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [{ text: '换一种焊接工艺' }]),
  ])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([{ contradictionId: 'P1', matrixStatus: 'physical', directionCount: 1 }])
})

it('物理矛盾部分方向合法 → 候选与 skipped 并存，计数只算未选定方向', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [
      { text: '预热后快速升温', separationId: 'time' },
      { text: '换一种焊接工艺' },
      { text: '局部加热', separationId: 'space' },
    ]),
  ])

  expect(build.units.map(unit => [unit.feature, unit.separations.map(entry => entry.id)]))
    .toEqual([['预热后快速升温', ['time']], ['局部加热', ['space']]])
  expect(build.skipped).toEqual([{ contradictionId: 'P1', matrixStatus: 'physical', directionCount: 1 }])
})

it('物理矛盾没有方向 → 既不产候选也不记录', () => {
  const build = buildTrizCandidateUnits([], [physical('P1', [])])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([])
})

it('空白物理方向剔除，不计入 skipped', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [
      { text: '   ', separationId: 'time' },
      { text: '', separationId: 'time' },
      { text: '有效方向', separationId: 'time' },
    ]),
  ])

  expect(build.units.map(unit => unit.feature)).toEqual(['有效方向'])
  expect(build.skipped).toEqual([])
})

it('负控制：旧对角格技术矛盾没有分离选择，只记入 skipped', () => {
  const build = buildTrizCandidateUnits([
    contradiction('C1', 'physical', ['方向甲', '方向乙'], [], FIVE_SEPARATIONS),
  ])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([{ contradictionId: 'C1', matrixStatus: 'physical', directionCount: 2 }])
})

it('负控制：矩阵转录空缺有方向也不折候选', () => {
  const build = buildTrizCandidateUnits([contradiction('C3', 'gap', ['方向甲'], [])])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([{ contradictionId: 'C3', matrixStatus: 'gap', directionCount: 1 }])
})

it('无方向的空原理矛盾既不产候选也不记录', () => {
  const build = buildTrizCandidateUnits([contradiction('C1', 'gap', [], [])])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([])
})

it('空白技术方向剔除：剩余方向数决定候选数与计数', () => {
  const noPrinciple = buildTrizCandidateUnits([contradiction('C1', 'gap', ['   ', ''], [])])
  expect(noPrinciple.units).toEqual([])
  expect(noPrinciple.skipped).toEqual([])

  const build = buildTrizCandidateUnits([contradiction('C2', 'recommended', ['  ', '有效方向 ', ''])])
  expect(build.units).toHaveLength(1)
  expect(build.units[0]!.feature).toBe('有效方向')
})

it('原理名称缺失时按编号引用，候选文本不出现悬空空格', () => {
  const build = buildTrizCandidateUnits([
    contradiction('C1', 'recommended', ['方向甲'], [{ number: 35, name: '' }, { number: 1, name: '分割原理' }]),
  ])

  expect(build.units[0]!.insight).toBe('借助35、1 分割原理化解「运动物体长度」与「运动物体重量」的取舍')
})

it('分离名称缺失时按 id 引用，候选文本不出现悬空空格', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [{ text: '方向甲', separationId: 'time' }], [separation('time', '')]),
  ])

  expect(build.units[0]!.insight).toBe(`借助「time」化解「温度」的「${DEMAND_HIGH}」与「${DEMAND_LOW}」冲突`)
})

it('分离原理 id 在矛盾资产中找不到时按未选定处理', () => {
  const build = buildTrizCandidateUnits([], [
    physical('P1', [{ text: '方向甲', separationId: 'missing' }]),
  ])

  expect(build.units).toEqual([])
  expect(build.skipped).toEqual([{ contradictionId: 'P1', matrixStatus: 'physical', directionCount: 1 }])
})

it('技术与物理混合时技术候选先编号，物理候选追加在后', () => {
  const build = buildTrizCandidateUnits(
    [contradiction('C1', 'recommended', ['技术方向甲', '技术方向乙'])],
    [physical('P1', [{ text: '物理方向', separationId: 'time' }])],
  )

  expect(build.units.map(unit => [unit.id, unit.contradictionId])).toEqual([
    ['K1', 'C1'],
    ['K2', 'C1'],
    ['K3', 'P1'],
  ])
})

it('支撑恰好一类：原理与分离原理不同时非空，分离支撑只带一条', () => {
  const build = buildTrizCandidateUnits(
    [contradiction('C1', 'recommended', ['技术方向'])],
    [physical('P1', [{ text: '物理方向', separationId: 'time' }])],
  )

  for (const unit of build.units) {
    expect([unit.principles.length > 0, unit.separations.length > 0].filter(Boolean)).toHaveLength(1)
    if (unit.separations.length > 0) expect(unit.separations).toHaveLength(1)
  }
})

it('确定性：同一输入两次构建结果深相等', () => {
  const contradictions = [contradiction('C1', 'recommended', ['技术方向'])]
  const physicalContradictions = [physical('P1', [{ text: '物理方向', separationId: 'time' }])]

  expect(buildTrizCandidateUnits(contradictions, physicalContradictions))
    .toEqual(buildTrizCandidateUnits(contradictions, physicalContradictions))
})

it('空输入得到空的候选产物', () => {
  expect(buildTrizCandidateUnits([])).toEqual({ units: [], skipped: [] })
})
