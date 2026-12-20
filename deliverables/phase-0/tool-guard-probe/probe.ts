import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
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

function realpathThroughExistingAncestor(target: string): string {
  let current = target
  const suffix: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(basename(current))
    current = parent
  }
  const real = existsSync(current) ? realpathSync(current) : current
  return resolve(real, ...suffix)
}

function hasManagedCaseComponent(value: string): boolean {
  return value.split(/[\\/]+/u).some(segment => segment.toLowerCase() === '_patent-case')
}

function classifyWrite(workspaceRoot: string, requested: string):
  | { decision: 'allow'; effect: 'external-change'; target: string }
  | { decision: 'deny'; reason: string } {
  const realRoot = realpathSync(workspaceRoot)
  const lexical = isAbsolute(requested) ? resolve(requested) : resolve(realRoot, requested)
  const target = realpathThroughExistingAncestor(lexical)
  const rel = relative(realRoot, target)
  if (rel === '..' || rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) || isAbsolute(rel)) {
    return { decision: 'deny', reason: 'path leaves the authorized workspace' }
  }
  if (hasManagedCaseComponent(rel)) {
    return { decision: 'deny', reason: 'generic tools cannot write managed case package data' }
  }
  return { decision: 'allow', effect: 'external-change', target }
}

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

const workspace = mkdtempSync(join(tmpdir(), 'dsh-patent-tool-guard-'))
mkdirSync(join(workspace, '_patent-case', 'packages', 'matter-a', 'commits'), { recursive: true })
mkdirSync(join(workspace, '04-撰写'), { recursive: true })
try {
  symlinkSync(
    join(workspace, '_patent-case'),
    join(workspace, '04-撰写', 'linked-case'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
} catch (linkError) {
  void linkError // Windows without directory-link privilege still runs the lexical cases.
}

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
      const classification = classifyWrite(workspace, args.file_path)
      if (classification.decision === 'deny') return { kind: 'deny', reason: classification.reason }
      classifications.push({ tool: exec.name, target: classification.target, effect: classification.effect })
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
      file_path: join(workspace, '_patent-case', 'packages', 'matter-a', 'commits', 'c1.json'),
      content: '{}',
    }),
    traversalWrite: await call('traversal-write', 'write', {
      file_path: join(workspace, '04-撰写', '..', '_patent-case', 'records', 'bad.json'),
      content: '{}',
    }),
    linkedPackageWrite: await call('linked-write', 'write', {
      file_path: join(workspace, '04-撰写', 'linked-case', 'packages', 'matter-a', 'bad.json'),
      content: '{}',
    }),
    outsideWorkspaceWrite: await call('outside-write', 'write', {
      file_path: join(dirname(workspace), 'outside-' + Date.now() + '.md'),
      content: 'outside',
    }),
    dailyFileWrite: await call('daily-write', 'write', {
      file_path: join(workspace, '04-撰写', '说明书.md'),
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

  const failures: string[] = []
  const realWorkspace = realpathSync(workspace)
  const displayPath = (value: string): string => value
    .replaceAll(realWorkspace, '<workspace>')
    .replaceAll(workspace, '<workspace>')
  for (const [name, value] of Object.entries({
    managedPackageWrite: results.managedPackageWrite,
    traversalWrite: results.traversalWrite,
    linkedPackageWrite: results.linkedPackageWrite,
    outsideWorkspaceWrite: results.outsideWorkspaceWrite,
    governedNetworkCall: results.governedNetworkCall,
  })) {
    if (!value.isError) failures.push(name + ' was not denied')
  }
  if (results.dailyFileWrite.isError) failures.push('daily file write was denied')
  if (results.cleanNetworkCall.isError) failures.push('clean network call was denied')
  if (results.effects.length !== 2) failures.push('tool body execution count was ' + results.effects.length + ', expected 2')
  if (!results.effects.some(value => value.startsWith('write:'))) failures.push('daily write body did not run')
  if (!results.effects.some(value => value === 'web_fetch:https://example.invalid/public')) failures.push('clean network body did not run')
  if (results.classifications.length !== 1 || results.classifications[0]?.effect !== 'external-change') {
    failures.push('daily write was not classified as external-change')
  }
  if (hasManagedCaseComponent('C:\\case\\04-撰写\\..\\_patent-case\\packages\\bad.json') !== true) {
    failures.push('Windows path component detection failed')
  }
  const passed = failures.length === 0
  const sanitized = {
    ...results,
    effects: results.effects.map(displayPath),
    classifications: results.classifications.map(item => ({ ...item, target: displayPath(item.target) })),
  }
  console.log(JSON.stringify({ passed, failures, results: sanitized }, null, 2))
  if (!passed) process.exitCode = 1
} finally {
  await ctx.fiber.dispose()
  rmSync(workspace, { recursive: true, force: true })
}
