import { readFile, writeFile } from 'node:fs/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'plantask-recovery-dsh-drill'
export const inject = ['llm', 'tools', 'patentWorkflow']

let nextCall = 0

function toolChunks(spec) {
  const id = `plantask-drill-${++nextCall}`
  const args = JSON.stringify(spec.args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: spec.name, argumentsDelta: args },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: spec.name, arguments: args } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textChunks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function latestToolText(messages) {
  const message = messages.findLast(candidate => candidate.role === 'tool')
  if (message === undefined) return ''
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function environment(name) {
  const value = process.env[name]
  if (value === undefined || value.trim() === '') throw new Error(`plantask drill requires ${name}`)
  return value
}

function waitForTermination() {
  return new Promise(() => {
    setInterval(() => {}, 60_000)
  })
}

async function readEffectKeys(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}

async function recordEffect(file, key) {
  const keys = await readEffectKeys(file)
  if (!keys.includes(key)) {
    keys.push(key)
    await writeFile(file, JSON.stringify(keys), 'utf8')
  }
  return keys
}

function summary(value) {
  return {
    ok: true,
    state: value.state,
    generation: value.recovery?.generation,
    rounds: value.recovery?.rounds,
    roundCapExhausted: value.roundCapExhausted,
    outcomeUnknown: value.outcomeUnknown,
    completed: value.completed,
  }
}

async function externalRun(ctx, agent, action, input) {
  const manifest = {
    id: 'dsh_external_effect_v1',
    name: 'DSH external effect restart drill',
    caseType: 'review',
    stages: [{ id: 'external', strategy: 'chain', description: 'idempotent external side effect' }],
  }
  const runId = 'dsh-restart-run'
  const baseOperationId = `workflow:${runId}:${manifest.id}:external:e0`
  const executor = async (_stage, _context, _state, _signal, operation) => {
    const idempotencyKey = operation?.idempotencyKey
    if (idempotencyKey === undefined) throw new Error('executor received no stable idempotency key')
    await recordEffect(input.effectsPath, idempotencyKey)
    if (action === 'external-kill') {
      await writeFile(input.markerPath, JSON.stringify({ idempotencyKey, operationId: operation.operationId }), 'utf8')
      await waitForTermination()
    }
    return `external:${idempotencyKey}`
  }
  const result = await ctx.patentWorkflow.runWorkflow(manifest, { caseId: 'external-restart' }, executor, {
    runId,
    ...(action === 'external-retry' ? { retryUnknownOperations: [baseOperationId] } : {}),
  }, agent)
  return {
    ...summary(result),
    runId,
    baseOperationId,
    effectKeys: await readEffectKeys(input.effectsPath),
  }
}

class DrillAdapter extends LlmAdapter {
  async *stream(options) {
    const action = environment('DSH_PLANTASK_DRILL_ACTION')
    const caseId = process.env.DSH_PLANTASK_DRILL_CASE ?? 'approve-case'
    const last = options.messages.at(-1)
    if (last?.role === 'tool') {
      const result = latestToolText(options.messages)
      if (action === 'park-many') {
        await writeFile(environment('DSH_PLANTASK_DRILL_MARKER'), result, 'utf8')
        await waitForTermination()
      }
      for (const chunk of textChunks(`PLANTASK_DRILL_RESULT ${result}`)) yield chunk
      return
    }
    for (const chunk of toolChunks({
      name: 'plantask_restart_probe',
      args: { action, caseId },
    })) yield chunk
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['plantask-recovery-drill'], new DrillAdapter())
  ctx.tools.register(defineTool({
    name: 'plantask_restart_probe',
    description: 'Drive a real dsh plantask recovery scenario for process-restart verification.',
    parameters: {
      action: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('plantask restart probe requires a calling agent')
      try {
        let result
        if (args.action === 'park-many') {
          const parked = []
          for (const caseId of ['approve-case', 'cap-case', 'owner-case']) {
            parked.push(summary(await ctx.patentWorkflow.runPlantask(agent, caseId, ['步骤A', '步骤B'], {
              autoApprove: false,
            })))
          }
          result = { ok: true, parked }
        } else if (args.action === 'approve') {
          result = summary(await ctx.patentWorkflow.approve(agent, args.caseId, { expectedGeneration: 1 }))
        } else if (args.action === 'reject') {
          result = summary(await ctx.patentWorkflow.reject(agent, args.caseId, {
            expectedGeneration: 1,
            feedback: '补证',
          }))
        } else if (args.action === 'replan-cap') {
          const parked = await ctx.patentWorkflow.runPlantask(agent, args.caseId, ['步骤D'], {
            autoApprove: false,
          })
          result = summary(await ctx.patentWorkflow.reject(agent, args.caseId, {
            expectedGeneration: parked.recovery.generation,
            feedback: '仍不足',
          }))
        } else if (args.action === 'impersonate') {
          result = summary(await ctx.patentWorkflow.approve(agent, args.caseId, { expectedGeneration: 1 }))
        } else if (args.action === 'external-kill' || args.action === 'external-stop' || args.action === 'external-retry') {
          result = await externalRun(ctx, agent, args.action, {
            markerPath: environment('DSH_PLANTASK_DRILL_MARKER'),
            effectsPath: environment('DSH_PLANTASK_DRILL_EFFECTS'),
          })
        } else {
          throw new Error(`unknown plantask drill action: ${args.action}`)
        }
        return { text: JSON.stringify(result) }
      } catch (error) {
        return {
          text: JSON.stringify({
            ok: false,
            code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'UNKNOWN',
            message: error instanceof Error ? error.message : String(error),
          }),
        }
      }
    },
  }))
}
