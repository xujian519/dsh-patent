import { expect, it } from 'vitest'

import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import { compilePlan, type PlanSignal, type WorkflowManifest } from '@deepseek-ai/dsh-patent-core'
import PatentWorkflow from '@deepseek-ai/dsh-patent-workflow'
import { appendPlanCompiledEvent } from '../src/plan/event.ts'

const manifest: WorkflowManifest = {
  id: 'plan-event-test',
  name: '计划事件测试',
  caseType: 'test',
  stages: [
    {
      id: 'novelty',
      strategy: 'chain',
      description: '新颖性分析',
      selection: { kind: 'analysis', requiresGrounds: ['novelty'] },
    },
  ],
}

const signal: PlanSignal = {
  source: 'input',
  grounds: [
    { id: 'novelty', label: '新颖性', article: '专利法第22条第2款', negated: false, matched: '新颖性' },
  ],
}

const plan = compilePlan(manifest, signal, { novelty: { analyzedBy: 'novelty' } }, {
  mode: 'shadow',
  atomNames: new Set(),
  projections: new Set(),
})

it('appendPlanCompiledEvent 无 agent 时静默返回', () => {
  expect(() => { appendPlanCompiledEvent(undefined, plan.selection) }).not.toThrow()
})

it('appendPlanCompiledEvent 以 ignorable 事件写入会话', () => {
  const session = createDetachedSessionSync(SessionId('plan-event'))

  appendPlanCompiledEvent({ session }, plan.selection, 'run-1')

  const event = session.snapshotEvents().find(item => item.type === 'patent/plan-compiled')
  expect(event?.ignorable).toBe(true)
  expect(event?.data).toMatchObject({ planId: plan.selection.planId, runId: 'run-1' })
})

it('服务方法把计划写入调用方会话', () => {
  const workflow = new PatentWorkflow(new Context())
  const session = createDetachedSessionSync(SessionId('plan-event-service'))

  workflow.appendPlanCompiledEvent({ session }, plan.selection)

  expect(session.snapshotEvents().some(item => item.type === 'patent/plan-compiled')).toBe(true)
})
