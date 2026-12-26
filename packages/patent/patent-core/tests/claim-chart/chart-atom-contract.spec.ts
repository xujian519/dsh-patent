import { expect, it } from 'vitest'
import { claimChartAtom } from '../../src/atoms/handlers/builtin/chart.ts'

it('atom 契约声明按模式派生目标所读的输入键', () => {
  expect(claimChartAtom.inputSchema).toEqual(['claim', 'chart_targets', 'chart_mode', 'office_action', 'prior_art'])
})
