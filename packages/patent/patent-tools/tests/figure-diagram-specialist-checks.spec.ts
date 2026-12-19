import { describe, expect, it } from 'vitest'
import type { CaseId, FigureId, PdirSemantic, Relation } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import {
  checkDiagramSpecialty,
  DIAGRAM_SPECIALTY_PROFILES,
  type DiagramSpecialtyInput,
} from '../src/figure/diagram-specialist-checks.ts'

const CASE_ID = 'case-d3' as CaseId
const FIGURE_ID = 'fig-1' as FigureId

/** 编译单张图。 */
function compile(typeId: string, input: Record<string, JsonValue>): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{ figureId: FIGURE_ID, figureNumber: 1, typeId, input: { figure_type: input['figure_type'] ?? typeId, ...input } }],
  })
}

/** 按图运行专项检查。 */
function run(
  pdir: PdirSemantic,
  options: Omit<DiagramSpecialtyInput, 'pdir' | 'figureId'> = {},
) {
  return checkDiagramSpecialty({ pdir, figureId: FIGURE_ID, ...options })
}

/** 把唯一关系的方向改写成指定值。 */
function withRelationDirection(pdir: PdirSemantic, direction: Relation['direction']): PdirSemantic {
  return {
    ...pdir,
    document: {
      ...pdir.document,
      relations: pdir.document.relations.map(relation => ({ ...relation, direction })),
    },
  }
}

describe('D3 diagram specialist checks', () => {
  it('publishes a profile per specialist type and leaves other types unsupported', () => {
    expect(Object.keys(DIAGRAM_SPECIALTY_PROFILES).sort()).toEqual([
      'electrical.circuit',
      'mechanical.plot',
      'software.flow',
      'software.sequence',
      'software.state',
      'system.block',
    ])
    for (const profile of Object.values(DIAGRAM_SPECIALTY_PROFILES)) {
      expect(profile.supported).toBe(true)
      expect(profile.checks.length).toBeGreaterThan(0)
      expect(profile.limitations.length).toBeGreaterThan(0)
    }
    const pdir = compile('flowchart', {
      steps: [{ id: 'a', label: '开始', next: [] }],
    })
    const unsupported = checkDiagramSpecialty({
      pdir: {
        ...pdir,
        figures: pdir.figures.map(figure => ({ ...figure, typeId: 'mechanical.section' })),
      },
      figureId: FIGURE_ID,
    })
    expect(unsupported.status).toBe('not_applicable')
    expect(unsupported.profile).toBeUndefined()
    expect(unsupported.findings).toHaveLength(1)
    expect(unsupported.findings[0]).toMatchObject({ check: 'diagram-type-unsupported', status: 'not_applicable' })
    expect(() => checkDiagramSpecialty({ pdir, figureId: 'missing' as FigureId })).toThrow(/没有图/u)
  })

  it('checks flowchart branches, reachability, labeled/acknowledged cycles and step correspondence', () => {
    const positive = compile('flowchart', {
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '处理', next: ['c'] },
        { id: 'c', label: '结束', next: [] },
      ],
    })
    const passed = run(positive, { expectedSteps: ['开始', '处理', '结束'] })
    expect(passed.status).toBe('passed')
    expect(passed.profile?.supported).toBe(true)
    expect(passed.summary).toContain('software.flow')
    expect(passed.findings).toEqual([])

    const branch = compile('flowchart', {
      steps: [
        { id: 'a', label: '判断', next: ['b', 'c'] },
        { id: 'b', label: '是', next: [] },
        { id: 'c', label: '否', next: [] },
      ],
    })
    const branched = run(branch, { expectedSteps: ['判断', '是', '否'] })
    expect(branched.status).toBe('passed')
    expect(branched.findings).toContainEqual(expect.objectContaining({
      check: 'flow-branch',
      status: 'passed',
      severity: 'advisory',
    }))

    const labeledLoop = compile('flowchart', {
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '结束', next: [] },
        { id: 'c', label: '重试', next: [{ id: 'd', label: '再次重试' }] },
        { id: 'd', label: '等待', next: [{ id: 'c', label: '超时重试' }] },
      ],
    })
    const looped = run(labeledLoop, { expectedSteps: ['开始', '结束', '重试', '等待'] })
    expect(looped.status).toBe('failed')
    expect(looped.findings.map(finding => finding.check)).toContain('flow-cycle-labeled')
    expect(looped.findings.filter(finding => finding.check === 'flow-unreachable')).toHaveLength(2)
    const acknowledged = run(labeledLoop, {
      expectedSteps: ['开始', '结束', '重试', '等待'],
      acknowledged: { unreachable: ['重试', '等待'], cycles: [['重试', '等待']] },
    })
    expect(acknowledged.status).toBe('passed')

    const unlabeledLoop = compile('flowchart', {
      steps: [
        { id: 'a', label: '开始', next: ['b'] },
        { id: 'b', label: '处理', next: ['a'] },
      ],
    })
    const failedLoop = run(unlabeledLoop, { expectedSteps: ['开始', '处理'] })
    expect(failedLoop.status).toBe('failed')
    expect(failedLoop.findings.some(finding => finding.check === 'flow-cycle-unlabeled')).toBe(true)

    const partialAck = run(unlabeledLoop, {
      expectedSteps: ['开始', '处理'],
      acknowledged: { cycles: [['开始'], []] },
    })
    expect(partialAck.status).toBe('failed')
    expect(partialAck.findings.some(finding => finding.check === 'flow-cycle-unlabeled' && finding.status === 'failed')).toBe(true)

    const reversedDeclaration = compile('flowchart', {
      steps: [
        { id: 'b', label: '结束', next: [] },
        { id: 'a', label: '开始', next: ['b'] },
      ],
    })
    const graphOrdered = run(reversedDeclaration, { expectedSteps: ['开始', '结束'] })
    expect(graphOrdered.status).toBe('passed')
    expect(graphOrdered.findings.some(finding => finding.check === 'flow-step-order')).toBe(false)

    const reversedExpected = run(positive, { expectedSteps: ['结束', '处理', '开始'] })
    expect(reversedExpected.status).toBe('failed')
    expect(reversedExpected.findings).toContainEqual(expect.objectContaining({
      check: 'flow-step-order',
      status: 'failed',
    }))

    const stepMismatch = compile('flowchart', {
      steps: [
        { id: 'a', label: '一', next: ['b'] },
        { id: 'b', label: '二', next: [] },
      ],
    })
    expect(run(stepMismatch, { expectedSteps: ['一', '二', '三'] }).findings
      .some(finding => finding.check === 'flow-step-missing')).toBe(true)
    expect(run(stepMismatch, { expectedSteps: ['一'] }).findings
      .some(finding => finding.check === 'flow-step-unexpected')).toBe(true)
    expect(run(stepMismatch, { expectedSteps: ['二', '一'] }).findings
      .some(finding => finding.check === 'flow-step-order')).toBe(true)
    const unassessed = run(stepMismatch)
    expect(unassessed.status).toBe('not_assessed')
    expect(unassessed.findings.some(finding => finding.check === 'flow-steps-not-assessed')).toBe(true)
  })

  it('checks block direction, disconnected blocks and cycles; state initial/final order and unreachability', () => {
    const block = compile('block_diagram', {
      blocks: [
        { id: 'a', label: '输入', type: 'input' },
        { id: 'b', label: '处理' },
        { id: 'c', label: '输出', type: 'output' },
      ],
      connections: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    })
    expect(run(block).status).toBe('passed')

    const disconnected = compile('block_diagram', {
      blocks: [
        { id: 'a', label: '输入', type: 'input' },
        { id: 'b', label: '处理' },
        { id: 'c', label: '孤立' },
      ],
      connections: [{ from: 'a', to: 'b' }],
    })
    expect(run(disconnected).findings.some(finding => finding.check === 'block-disconnected')).toBe(true)
    expect(run(disconnected, { acknowledged: { dangling: ['c'] } }).status).toBe('passed')

    const badDirection = withRelationDirection(block, 'undirected')
    expect(run(badDirection).findings.some(finding => finding.check === 'block-direction-mismatch')).toBe(true)

    const unlabeledCycle = compile('block_diagram', {
      blocks: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
      connections: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
    })
    expect(run(unlabeledCycle).findings.some(finding => finding.check === 'block-cycle-unlabeled')).toBe(true)
    const labeledCycle = compile('block_diagram', {
      blocks: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
      connections: [
        { from: 'a', to: 'b', label: '反馈' },
        { from: 'b', to: 'a', label: '返回' },
      ],
    })
    expect(run(labeledCycle).status).toBe('passed')
    const ackCycle = run(unlabeledCycle, { acknowledged: { cycles: [['a', 'b']] } })
    expect(ackCycle.status).toBe('passed')

    const state = compile('state_diagram', {
      states: [
        { id: 's0', label: '', kind: 'initial' },
        { id: 's1', label: '运行' },
        { id: 's2', label: '结束', kind: 'final' },
        { id: 's3', label: '孤立' },
      ],
      transitions: [
        { from: 's0', to: 's1', label: '启动' },
        { from: 's1', to: 's2', label: '完成' },
      ],
    })
    const stateReport = run(state)
    expect(stateReport.status).toBe('failed')
    expect(stateReport.findings.some(finding => finding.check === 'state-unreachable')).toBe(true)
    expect(run(state, { acknowledged: { dangling: ['s3'] } }).status).toBe('passed')
    const afterFinal = compile('state_diagram', {
      states: [
        { id: 's0', label: '', kind: 'initial' },
        { id: 's1', label: '结束', kind: 'final' },
      ],
      transitions: [
        { from: 's0', to: 's1', label: '完成' },
        { from: 's1', to: 's0', label: '重启' },
      ],
    })
    expect(run(afterFinal).findings.some(finding => finding.check === 'state-after-final')).toBe(true)
    expect(run(withRelationDirection(state, 'undirected')).findings
      .some(finding => finding.check === 'state-transition-undirected')).toBe(true)
    const noEnds = compile('state_diagram', {
      states: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
      transitions: [{ from: 'a', to: 'b' }],
    })
    expect(run(noEnds).status).toBe('not_assessed')
    expect(run(noEnds).findings.map(finding => finding.check)).toEqual(expect.arrayContaining([
      'state-initial-missing',
      'state-final-missing',
    ]))
  })

  it('checks sequence call/return ordering and acknowledgements, including self and direction faults', () => {
    const pdir = compile('sequence_diagram', {
      sequence: {
        participants: [
          { id: 'a', label: '甲' },
          { id: 'b', label: '乙' },
        ],
        messages: [
          { from: 'a', to: 'b', label: '请求' },
          { from: 'b', to: 'a', label: '应答', kind: 'return' },
        ],
      },
    })
    expect(run(pdir).status).toBe('passed')

    const reverse = compile('sequence_diagram', {
      sequence: {
        participants: [
          { id: 'a', label: '甲' },
          { id: 'b', label: '乙' },
        ],
        messages: [{ from: 'b', to: 'a', label: '提前返回', kind: 'return' }],
      },
    })
    expect(run(reverse).findings.some(finding => finding.check === 'sequence-return-without-call')).toBe(true)
    const acknowledged = run(reverse, { acknowledged: { reverseTiming: ['b->a'] } })
    expect(acknowledged.status).toBe('passed')
    expect(acknowledged.findings.some(finding => finding.check === 'sequence-reverse-timing-acknowledged')).toBe(true)
    expect(run(withRelationDirection(pdir, 'undirected')).findings
      .some(finding => finding.check === 'sequence-direction-mismatch')).toBe(true)
    const selfMutation: PdirSemantic = {
      ...pdir,
      document: {
        ...pdir.document,
        relations: pdir.document.relations.map((relation, index) => index === 0
          ? { ...relation, target: relation.source }
          : relation),
      },
    }
    expect(run(selfMutation).findings.some(finding => finding.check === 'sequence-self-message')).toBe(true)
  })

  it('checks circuit unconnected components, polarity and geometric crossing without claiming a connection', () => {
    const connected = compile('circuit', {
      circuit: {
        components: [
          { id: 'b', kind: 'battery', col: 0, row: 0 },
          { id: 'd', kind: 'diode', col: 1, row: 0 },
          { id: 'r', kind: 'resistor', col: 2, row: 0 },
        ],
        connections: [
          { from: 'b', to: 'd' },
          { from: 'd', to: 'r' },
          { from: 'r', to: 'b' },
        ],
      },
    })
    expect(run(connected).status).toBe('passed')

    const unconnected = compile('circuit', {
      circuit: {
        components: [
          { id: 'r1', kind: 'resistor', col: 0, row: 0 },
          { id: 'c1', kind: 'capacitor', col: 1, row: 0 },
        ],
        connections: [],
      },
    })
    expect(run(unconnected).findings.filter(finding => finding.check === 'circuit-unconnected-component')).toHaveLength(2)
    expect(run(unconnected, { acknowledged: { dangling: ['r1', 'c1'] } }).status).toBe('passed')

    const badPolarity = compile('circuit', {
      circuit: {
        components: [
          { id: 'd', kind: 'diode', col: 0, row: 0 },
          { id: 'r1', kind: 'resistor', col: 1, row: 0 },
          { id: 'r2', kind: 'resistor', col: 2, row: 0 },
        ],
        connections: [
          { from: 'd', to: 'r1' },
          { from: 'd', to: 'r2' },
        ],
      },
    })
    expect(run(badPolarity).findings.some(finding => finding.check === 'circuit-polarity-ambiguous')).toBe(true)
    const onePinPolarity = compile('circuit', {
      circuit: {
        components: [
          { id: 'd', kind: 'diode', col: 0, row: 0 },
          { id: 'r', kind: 'resistor', col: 1, row: 0 },
        ],
        connections: [{ from: 'd', to: 'r' }],
      },
    })
    expect(run(onePinPolarity).status).toBe('not_assessed')
    expect(run(onePinPolarity).findings.some(finding => finding.check === 'circuit-polarity-unmeasured')).toBe(true)

    const crossing = compile('circuit', {
      circuit: {
        components: [
          { id: 'a', kind: 'resistor', col: 0, row: 1 },
          { id: 'b', kind: 'resistor', col: 2, row: 1 },
          { id: 'c', kind: 'resistor', col: 1, row: 0 },
          { id: 'd', kind: 'resistor', col: 1, row: 2 },
        ],
        connections: [
          { from: 'a', to: 'b' },
          { from: 'c', to: 'd' },
        ],
      },
    })
    const crossingReport = run(crossing)
    expect(crossingReport.findings.some(finding => finding.check === 'circuit-crossing')).toBe(true)
    expect(crossingReport.status).toBe('passed')
  })

  it('covers optional payload fields, duplicate cycles, diamonds and circuit layout edge paths', () => {
    const flow = compile('flowchart', {
      steps: [
        { id: 'a', label: '开始', next: ['b', 'c'] },
        { id: 'b', label: '', next: ['d'] },
        { id: 'c', label: '分支', next: ['d'] },
        { id: 'd', label: '结束', next: ['a'] },
      ],
    })
    expect(run(flow, { expectedSteps: ['开始', '', '分支', '结束'] }).status).toBe('failed')
    const loop = compile('flowchart', {
      steps: [
        { id: 's', label: '开始', next: ['a'] },
        { id: 'a', label: '甲', next: ['b'] },
        { id: 'b', label: '乙', next: ['a'] },
      ],
    })
    const duplicateRelation: Relation = {
      ...loop.document.relations[2]!,
      id: 'dup' as Relation['id'],
    }
    const withDuplicate: PdirSemantic = {
      ...loop,
      document: {
        ...loop.document,
        relations: [...loop.document.relations, duplicateRelation],
      },
      figures: loop.figures.map(figure => ({
        ...figure,
        relations: [...figure.relations, duplicateRelation.id],
      })),
    }
    expect(run(withDuplicate, { expectedSteps: ['开始', '甲', '乙'] }).status).toBe('failed')

    const unnamed = compile('flowchart', {
      steps: [
        { id: 'a', label: '', next: ['b'] },
        { id: 'b', label: '', next: ['a'] },
      ],
    })
    expect(run(unnamed, { expectedSteps: ['a', 'b'] }).status).toBe('failed')

    const numberedFlow = compile('flowchart', {
      numerals: { a: '1', b: '2', c: '3', d: '4' },
      steps: [
        { id: 'a', label: '开始', next: ['b', 'c'] },
        { id: 'b', label: '分支一', next: ['d'] },
        { id: 'c', label: '分支二', next: ['d'] },
        { id: 'd', label: '结束', next: [] },
      ],
    })
    expect(run(numberedFlow, { expectedSteps: ['开始', '分支一', '分支二', '结束'] }).status).toBe('passed')

    const blockDiamond = compile('block_diagram', {
      blocks: [
        { id: 'a', label: '甲' },
        { id: 'b', label: '乙' },
        { id: 'c', label: '丙' },
        { id: 'd', label: '丁' },
      ],
      connections: [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c' },
        { from: 'b', to: 'd' },
        { from: 'c', to: 'd' },
      ],
    })
    expect(run(blockDiamond).status).toBe('passed')

    const stateDiamond = compile('state_diagram', {
      states: [
        { id: 's0', label: '', kind: 'initial' },
        { id: 's1', label: '甲' },
        { id: 's2', label: '乙' },
        { id: 's3', label: '结束', kind: 'final' },
      ],
      transitions: [
        { from: 's0', to: 's1' },
        { from: 's0', to: 's2' },
        { from: 's1', to: 's3' },
        { from: 's2', to: 's3' },
      ],
    })
    expect(run(stateDiamond).status).toBe('passed')
    const stateNoStates: PdirSemantic = {
      ...stateDiamond,
      figures: stateDiamond.figures.map(figure => ({ ...figure, payload: { version: 1 } as never })),
    }
    expect(run(stateNoStates).status).toBe('not_assessed')

    const sequence = compile('sequence_diagram', {
      sequence: {
        participants: [
          { id: 'a', label: '甲' },
          { id: 'b', label: '乙' },
        ],
        messages: [{ from: 'a', to: 'b', label: '请求' }],
      },
    })
    const noPayload: PdirSemantic = {
      ...sequence,
      figures: sequence.figures.map(figure => ({ ...figure, payload: { version: 1 } as never })),
    }
    expect(run(noPayload).status).toBe('passed')
    const missingRelation: PdirSemantic = {
      ...sequence,
      figures: sequence.figures.map(figure => ({
        ...figure,
        relations: [...figure.relations, 'missing' as never],
      })),
    }
    expect(run(missingRelation).status).toBe('passed')

    const circuit = compile('circuit', {
      circuit: {
        components: [
          { id: 'a', label: '', kind: 'resistor', col: 0, row: 0 },
          { id: 'b', label: 'R1', kind: 'resistor', col: 1, row: 0 },
          { id: 'c', kind: 'resistor', col: 0, row: 1 },
          { id: 'd', kind: 'resistor', col: 1, row: 1 },
        ],
        connections: [
          { from: 'a', to: 'b', label: '信号' },
          { from: 'c', to: 'd' },
        ],
        cell_width_mm: 20,
        cell_height_mm: 15,
      },
    })
    expect(run(circuit).status).toBe('passed')
    const crossing = compile('circuit', {
      circuit: {
        components: [
          { id: 'a', kind: 'resistor', col: 0, row: 1 },
          { id: 'b', kind: 'resistor', col: 2, row: 1 },
          { id: 'c', kind: 'resistor', col: 1, row: 0 },
          { id: 'd', kind: 'resistor', col: 1, row: 2 },
        ],
        connections: [
          { from: 'a', to: 'b' },
          { from: 'c', to: 'd' },
        ],
      },
    })
    const missingCircuitComponents: PdirSemantic = {
      ...crossing,
      document: { ...crossing.document, components: [] },
    }
    expect(run(missingCircuitComponents).findings.some(finding => finding.check === 'circuit-crossing')).toBe(true)
    const noViews: PdirSemantic = {
      ...crossing,
      figures: crossing.figures.map(figure => ({ ...figure, views: [] })),
    }
    expect(run(noViews).status).toBe('passed')
    const missingCircuitRelation: PdirSemantic = {
      ...circuit,
      figures: circuit.figures.map(figure => ({
        ...figure,
        relations: [...figure.relations, 'missing' as never],
      })),
    }
    expect(() => run(missingCircuitRelation)).toThrow(/missing relation/u)

    const oneUnit = compile('plot', {
      plot: {
        series: [{ name: '甲', points: [[0, 1]] }],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        data_source: '记录',
      },
    })
    expect(run(oneUnit).findings.some(finding => finding.check === 'plot-unit-missing')).toBe(true)
  })

  it('checks plot units, ranges, points, legends and data source', () => {
    const positive = compile('plot', {
      plot: {
        series: [
          { name: '甲', points: [[0, 10], [1, 20]] },
          { name: '乙', points: [[0, 5], [1, 15]] },
        ],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        y_unit: '℃',
        x_range: [0, 2],
        y_range: [0, 30],
        data_source: '实验记录 A-1',
      },
    })
    expect(run(positive).status).toBe('passed')

    const missingUnit = compile('plot', {
      plot: {
        series: [{ name: '甲', points: [[0, 10]] }],
        x_label: '时间',
        y_label: '温度',
      },
    })
    expect(run(missingUnit).findings.some(finding => finding.check === 'plot-unit-missing')).toBe(true)
    expect(run(missingUnit).findings.some(finding => finding.check === 'plot-data-source-missing')).toBe(true)

    const badRange = compile('plot', {
      plot: {
        series: [{ name: '甲', points: [[3, 10]] }],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        y_unit: '℃',
        x_range: [5, 1],
        y_range: [0, 10],
        data_source: '记录',
      },
    })
    expect(run(badRange).findings.some(finding => finding.check === 'plot-range-invalid')).toBe(true)

    const outOfRange = compile('plot', {
      plot: {
        series: [{ name: '甲', points: [[3, 10]] }],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        y_unit: '℃',
        x_range: [0, 2],
        y_range: [0, 5],
        data_source: '记录',
      },
    })
    expect(run(outOfRange).findings.filter(finding => finding.check === 'plot-point-out-of-range')).toHaveLength(2)

    const noLegend = compile('plot', {
      plot: {
        series: [{ points: [[0, 1]] }, { name: '乙', points: [[0, 2]] }],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        y_unit: '℃',
        data_source: '记录',
      },
    })
    expect(run(noLegend).findings.some(finding => finding.check === 'plot-legend-missing')).toBe(true)

    const noSource = compile('plot', {
      plot: {
        series: [{ points: [[0, 1]] }],
        x_label: '时间',
        y_label: '温度',
        x_unit: 's',
        y_unit: '℃',
      },
    })
    const noSourceReport = run(noSource)
    expect(noSourceReport.status).toBe('not_assessed')
    expect(noSourceReport.findings.some(finding => finding.check === 'plot-data-source-missing')).toBe(true)
  })
})
