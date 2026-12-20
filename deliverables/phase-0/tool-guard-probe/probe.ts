import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool, type PreToolDecision } from '@deepseek-ai/dsh-tools'

const effects: string[] = []
const classifications: { tool: string; target: string; effect: string }[] = []

const writeTool = defineTool({
  name: 'write',
  description: 'Synthetic file writer used by the execution-policy probe.',
  parameters: {
    file_path: { type: 'string', required: true },
    content: { type: 'string', required: true },
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  },
  async execute(args) {
    effects.push('write:' + args.file_path)
    return 'written'
  },
})

const webTool = defineTool({
  name: 'web_fetch',
  description: 'Synthetic network tool used by the execution-policy probe.',
  parameters: {
    url: { type: 'string', required: true },
    carriesCaseMaterial: { type: 'boolean', required: true },
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: value }],
  },
  async execute(args) {
    effects.push('web_fetch:' + args.url)
    return 'fetched'
  },
})

const ctx = new Context()
try {
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(writeTool)
  ctx.tools.register(webTool)

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (exec.name === 'write') {
      const args = exec.arguments as { file_path: string; content: string }
      if (args.file_path.includes('/_patent-case/')) {
        return { kind: 'deny', reason: 'generic tools cannot write managed case package data' }
      }
      classifications.push({ tool: exec.name, target: args.file_path, effect: 'external-change' })
    }
    if (exec.name === 'web_fetch') {
      const args = exec.arguments as { url: string; carriesCaseMaterial: boolean }
      if (args.carriesCaseMaterial) {
        return { kind: 'deny', reason: 'external network access is not allowed for this governed case material' }
      }
    }
    return next()
  })

  async function call(id: string, name: string, args: object): Promise<{ isError: boolean; text: string }> {
    const outcome = await ctx.tools.execute({
      calls: [{
        type: 'tool-call',
        id: brandString<ToolCallId>(id),
        name,
        arguments: JSON.stringify(args),
      }],
      signal: new AbortController().signal,
    })
    const result = outcome.results[0]?.result
    return {
      isError: result?.isError === true,
      text: result?.content.filter(block => block.type === 'text').map(block => block.text).join(' ') ?? '',
    }
  }

  const results = {
    managedPackageWrite: await call('managed-write', 'write', {
      file_path: '/case/_patent-case/packages/matter-a/commits/c1.json',
      content: '{}',
    }),
    dailyFileWrite: await call('daily-write', 'write', {
      file_path: '/case/04-撰写/说明书.md',
      content: 'human-readable change',
    }),
    governedNetworkCall: await call('governed-network', 'web_fetch', {
      url: 'https://example.invalid/upload',
      carriesCaseMaterial: true,
    }),
    cleanNetworkCall: await call('clean-network', 'web_fetch', {
      url: 'https://example.invalid/public',
      carriesCaseMaterial: false,
    }),
    effects,
    classifications,
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  await ctx.fiber.dispose()
}
