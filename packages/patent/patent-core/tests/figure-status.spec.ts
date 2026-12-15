import { describe, expect, it } from 'vitest'
import { aggregateFigureStatus } from '../src/figure/status.ts'
import type { FigureCheckOutcome, FigureFinding } from '../src/figure/status.ts'

/** 四态聚合：阻断、人工、提示三档与未评估/不适用的覆盖关系。 */

const passed: FigureCheckOutcome = { check: 'mark-comparison', status: 'passed' }

function finding(severity: FigureFinding['severity']): FigureFinding {
  return { check: 'probe', severity, message: `${severity} finding` }
}

describe('aggregateFigureStatus', () => {
  it('blocking 发现覆盖其他状态并判失败', () => {
    expect(aggregateFigureStatus([
      passed,
      { check: 'claim-alignment', status: 'not_assessed' },
    ], [finding('blocking')])).toBe('failed')
  })

  it('manual 发现判未评估，不能计入通过', () => {
    expect(aggregateFigureStatus([passed], [finding('manual')])).toBe('not_assessed')
  })

  it('advisory 不改变状态', () => {
    expect(aggregateFigureStatus([passed], [finding('advisory')])).toBe('passed')
  })

  it('任一检查失败时总状态为失败，优先于人工复核', () => {
    expect(aggregateFigureStatus([
      passed,
      { check: 'claim-alignment', status: 'failed' },
    ])).toBe('failed')
    expect(aggregateFigureStatus([
      { check: 'claim-alignment', status: 'failed' },
    ], [finding('manual')])).toBe('failed')
  })

  it('任一检查未评估时总状态为未评估', () => {
    expect(aggregateFigureStatus([
      passed,
      { check: 'claim-alignment', status: 'not_assessed' },
    ])).toBe('not_assessed')
  })

  it('全部检查不适用时为不适用', () => {
    expect(aggregateFigureStatus([
      { check: 'figure-numbering', status: 'not_applicable' },
      { check: 'claim-alignment', status: 'not_applicable' },
    ])).toBe('not_applicable')
  })

  it('部分不适用、其余通过时为通过', () => {
    expect(aggregateFigureStatus([
      passed,
      { check: 'claim-alignment', status: 'not_applicable' },
    ])).toBe('passed')
  })

  it('优先级 failed > not_assessed > not_applicable > passed：混合检查结果按最高优先档计', () => {
    expect(aggregateFigureStatus([
      { check: 'claim-alignment', status: 'failed' },
      { check: 'figure-numbering', status: 'not_assessed' },
    ])).toBe('failed')
    expect(aggregateFigureStatus([
      { check: 'claim-alignment', status: 'not_assessed' },
      { check: 'figure-numbering', status: 'not_applicable' },
    ])).toBe('not_assessed')
    expect(aggregateFigureStatus([
      { check: 'claim-alignment', status: 'failed' },
    ], [finding('advisory')])).toBe('failed')
    expect(aggregateFigureStatus([
      passed,
    ], [finding('blocking'), finding('advisory'), finding('manual')])).toBe('failed')
  })

  it('没有声明任何检查时为未评估，空发现不等于通过', () => {
    expect(aggregateFigureStatus([])).toBe('not_assessed')
  })
})
