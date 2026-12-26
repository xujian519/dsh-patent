import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'

export const inject = ['tools', 'patentWorkflow']

const summarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { text: { type: 'string', required: true } },
}

export async function apply(ctx) {
  const entry = process.env.DSH_EXAMPLE_MODE === 'lib' ? 'lib/index.js' : 'src/index.ts'
  const [{ defineTool }, { buildSessionHeader, SessionId }] = await Promise.all([
    import(new URL(`../../../packages/core/tools/${entry}`, import.meta.url).href),
    import(new URL(`../../../packages/core/session/${entry}`, import.meta.url).href),
  ])
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'patent_plantask_recovery_probe',
    description: 'Exercise durable plantask recovery, round cap, and unknown external operation handling.',
    parameters: {},
    output: {
      schema: summarySchema,
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(_args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('plantask recovery probe requires a calling agent')
      const mode = process.env.DSH_SNAPSHOT_PLANTASK_SCENARIO ?? 'all'
      const workspaceId = '/snapshot-workspace'
      if (mode === 'approve') {
        const parked = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-approve', ['步骤A', '步骤B'], {
          autoApprove: false,
          workspaceId,
        })
        const approved = await ctx.patentWorkflow.approve(agent, 'snapshot-approve', {
          expectedGeneration: parked.recovery.generation,
        })
        return { text: `parked=${parked.state} approved=${approved.state}` }
      }
      if (mode === 'round-cap') {
        const first = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-cap', ['步骤C'], { autoApprove: false, workspaceId })
        const replanned = await ctx.patentWorkflow.reject(agent, 'snapshot-cap', {
          expectedGeneration: first.recovery.generation,
          feedback: '补证',
        })
        const second = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-cap', ['步骤D'], { autoApprove: false, workspaceId })
        const capped = await ctx.patentWorkflow.reject(agent, 'snapshot-cap', {
          expectedGeneration: second.recovery.generation,
          feedback: '仍不足',
        })
        return { text: `replanned=${replanned.state} capped=${capped.state} cap_exhausted=${String(capped.roundCapExhausted === true)}` }
      }
      if (mode === 'owner-mismatch') {
        const parked = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-owner', ['步骤A'], { autoApprove: false, workspaceId })
        const sessionId = SessionId('snapshot-intruder')
        const intruder = {
          session: createDetachedSessionSync(sessionId, undefined, buildSessionHeader(sessionId, { cwd: workspaceId })),
        }
        try {
          await ctx.patentWorkflow.approve(intruder, 'snapshot-owner', {
            expectedGeneration: parked.recovery.generation,
          })
          return { text: `parked=${parked.state} owner_rejected=false` }
        } catch (error) {
          return { text: `parked=${parked.state} owner_rejected=true code=${error?.code ?? 'UNKNOWN'}` }
        }
      }
      if (mode === 'old-reader') {
        const parked = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-old-reader', ['步骤A'], {
          autoApprove: false,
          workspaceId,
        })
        const recovery = await agent.session.readEvents()
        const event = recovery.findLast(candidate => candidate.type === 'patent/plantask-recovery')
        const preP02Vocabulary = new Set(['patent/plantask'])
        const refused = event !== undefined && !preP02Vocabulary.has(event.type) && event.ignorable !== true
        return { text: `parked=${parked.state} old_reader_refused=${String(refused)} ignorable=${String(event?.ignorable === true)}` }
      }

      const journal = {
        async lookup() {},
        async begin() {},
        async complete() { throw new Error('snapshot simulated receipt write failure') },
      }
      const unknown = await ctx.patentWorkflow.runWorkflow({
        id: 'snapshot_unknown_v1',
        name: 'Snapshot unknown operation',
        caseType: 'review',
        stages: [{ id: 'external', strategy: 'chain', description: 'external operation' }],
      }, {}, async () => 'must not run', {
        runId: 'snapshot-unknown',
        operationJournal: journal,
      }, agent)

      if (mode === 'outcome-unknown') {
        return { text: `outcome_unknown=${String(unknown.outcomeUnknown !== undefined)}` }
      }

      const parked = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-approve', ['步骤A', '步骤B'], {
        autoApprove: false,
        workspaceId,
      })
      const approved = await ctx.patentWorkflow.approve(agent, 'snapshot-approve', {
        expectedGeneration: parked.recovery.generation,
      })
      const first = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-cap', ['步骤C'], { autoApprove: false, workspaceId })
      const replanned = await ctx.patentWorkflow.reject(agent, 'snapshot-cap', {
        expectedGeneration: first.recovery.generation,
        feedback: '补证',
      })
      const second = await ctx.patentWorkflow.runPlantask(agent, 'snapshot-cap', ['步骤D'], { autoApprove: false, workspaceId })
      const capped = await ctx.patentWorkflow.reject(agent, 'snapshot-cap', {
        expectedGeneration: second.recovery.generation,
        feedback: '仍不足',
      })

      return {
        text: `parked=${parked.state} approved=${approved.state} replanned=${replanned.state} capped=${capped.state} cap_exhausted=${String(capped.roundCapExhausted === true)} outcome_unknown=${String(unknown.outcomeUnknown !== undefined)}`,
      }
    },
  })))
}
