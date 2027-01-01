import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createEvaluateEvidenceTool } from '../src/tool/evaluate-evidence.ts'
import type { EvaluateEvidenceOutput } from '../src/tool/evaluate-evidence.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

const VALID_RULES = [
  'weights:',
  '  relevance: 0.5',
  '  legality: 0.25',
  '  authenticity: 0.25',
  'rules:',
  '  - ruleId: EVI-011',
  '    name: 域外证据审查规则',
  '    description: d',
  '    severity: major',
  '    action: notify',
  '    evidenceType: overseas',
  '    check:',
  '      type: overseas',
  '      method: multi_condition',
  '      conditions:',
  '        - evidence_notarized',
  '        - evidence_translated',
  '',
].join('\n')

const dirs: string[] = []

function ruleDir(files: Record<string, string | null> = { 'evidence-rules.yaml': VALID_RULES }): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-evaluate-rules-'))
  dirs.push(dir)
  for (const [name, content] of Object.entries(files)) {
    if (content === null) {
      mkdirSync(join(dir, name))
    } else {
      writeFileSync(join(dir, name), content, 'utf8')
    }
  }
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function run(ruleDirs?: readonly string[]): Promise<{ result: Awaited<ReturnType<typeof executeToolFixture>>; text: string }> {
  const tool = createEvaluateEvidenceTool(ruleDirs === undefined ? {} : { ruleDirs })
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(tool)
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId('ev-rules'),
    name: 'evaluate_evidence',
    arguments: { snippet: 's' },
  })
  const text = result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
  return { result, text }
}

describe('evaluate_evidence rule asset visibility (F-PAT-682)', () => {
  it('reports loaded rule source and no warnings for a valid asset', async () => {
    const dir = ruleDir()
    const { result, text } = await run([dir])
    expect(result.isError).toBe(false)
    if (result.isError) return
    expect(result.value).toMatchObject({ rulesEvaluated: true, rulesDegraded: false, ruleWarnings: [] })
    expect((result.value as EvaluateEvidenceOutput).ruleSource).toContain('evidence-rules.yaml')
    expect(text).toContain('证据规则资产:')
    expect(text).not.toContain('未评估')
  })

  it('fails configured missing, unreadable, corrupt, and zero-rule assets before judging', async () => {
    const missing = ruleDir({})
    const unreadable = ruleDir({ 'evidence-rules.yaml': null })
    const corrupt = ruleDir({ 'evidence-rules.yaml': 'rules: [ { id: 坏\n' })
    const zero = ruleDir({ 'evidence-rules.yaml': 'weights:\n  relevance: 0.5\n' })
    for (const dir of [missing, unreadable, corrupt, zero]) {
      const { result, text } = await run([dir])
      expect(result.isError, dir).toBe(true)
      expect(text, dir).toContain('证据规则资产不可用')
    }
  })

  it('keeps a partially degraded rule asset visible with its warnings', async () => {
    const dir = ruleDir({
      'evidence-rules.yaml': VALID_RULES.replace('weights:\n  relevance: 0.5', 'weights:\n  relevance: -1'),
    })
    const { result, text } = await run([dir])
    expect(result.isError).toBe(false)
    if (result.isError) return
    expect(result.value).toMatchObject({ rulesEvaluated: true, rulesDegraded: true })
    expect((result.value as EvaluateEvidenceOutput).ruleWarnings.join('；')).toContain('relevance')
    expect(text).toContain('规则加载警告:')
  })

  it('continues to a later candidate when an earlier candidate directory is missing', async () => {
    const missing = ruleDir({})
    const valid = ruleDir()
    const { result } = await run([missing, valid])
    expect(result.isError).toBe(false)
    if (result.isError) return
    expect((result.value as EvaluateEvidenceOutput).ruleSource).toContain(valid)
  })

  it('renders the explicit empty-rule mode and its warning when ruleDirs is omitted', async () => {
    const { result, text } = await run()
    expect(result.isError).toBe(false)
    if (result.isError) return
    expect(result.value).toMatchObject({ rulesEvaluated: false, rulesDegraded: true })
    expect(text).toContain('证据规则资产: 未加载')
    expect(text).toContain('规则加载警告:')
  })
})
