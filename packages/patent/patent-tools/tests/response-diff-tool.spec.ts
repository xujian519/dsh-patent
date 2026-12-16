import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { asJsonRecord, readJsonNumber } from '@deepseek-ai/dsh-patent-core'
import { artifactRef, putArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createResponseDiffTool } from '../src/tool/response-diff.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

let caseDir: string | undefined

afterEach(async () => {
  if (caseDir !== undefined) {
    await rm(caseDir, { recursive: true, force: true })
    caseDir = undefined
  }
})

async function makeCase(): Promise<string> {
  caseDir = await mkdtemp(join(tmpdir(), 'dsh-response-diff-'))
  return caseDir
}

async function ctxWith(...tools: ToolDefinition[]): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  for (const tool of tools) ctx.tools.register(tool)
  return ctx
}

function execute(ctx: Context, args: unknown, label: string) {
  return executeToolFixture(ctx, { signal, callId: ToolCallId(label), name: 'response_diff', arguments: args })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

const PREVIOUS = [
  '1. 一种装置，包括壳体。',
  '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
].join('\n')

const CURRENT = [
  '1. 一种装置，包括壳体。',
  '2. 根据权利要求1所述的装置，其特征在于，还包括螺旋弹簧。',
].join('\n')

describe('response_diff', () => {
  it('读取两份精确制品并渲染逐项变化', async () => {
    const dir = await makeCase()
    const previous = await putArtifact(dir, {
      name: 'oa_previous_claims',
      text: PREVIOUS,
      stageId: 'draft_claims',
      manifestId: 'patent_oa_response_v1',
      runId: 'run-1',
    })
    const current = await putArtifact(dir, {
      name: 'claims_draft',
      text: CURRENT,
      stageId: 'draft_claims',
      manifestId: 'patent_oa_response_v1',
      runId: 'run-2',
    })
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, {
      caseId: dir,
      previous: previous.ref,
      current: current.ref,
    }, 'rd-1')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected success')
    expect(text(result)).toContain('新增 0、删除 0、修改 1、编号调整 0、未改 1')
    expect(text(result)).toContain('权利要求 2：修改')
    expect(text(result)).toContain('还包括螺旋弹簧')
    const value = asJsonRecord(result.value)
    expect(readJsonNumber(value?.['amended'])).toBe(1)
    expect(readJsonNumber(value?.['unchanged'])).toBe(1)
    expect(value?.['changed']).toBe(true)
  })

  it('缺少制品时直接失败，不回退到最新版本', async () => {
    const dir = await makeCase()
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, {
      caseId: dir,
      previous: artifactRef('oa_previous_claims', '上一轮权项'),
      current: artifactRef('claims_draft', '本轮权项'),
    }, 'rd-2')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('不存在')
  })

  it('digest 与内容不符时失败', async () => {
    const dir = await makeCase()
    await mkdir(join(dir, 'artifacts'), { recursive: true })
    await writeFile(join(dir, 'artifacts', 'claims_draft@000000000000.md'), '与 digest 不符')
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, {
      caseId: dir,
      previous: 'claims_draft@000000000000',
      current: 'claims_draft@000000000000',
    }, 'rd-3')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('digest 与引用不符')
  })

  it('非制品错误按执行失败上报', async () => {
    const dir = await makeCase()
    await mkdir(join(dir, 'artifacts', 'claims_draft@000000000000.md'), { recursive: true })
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, {
      caseId: dir,
      previous: 'claims_draft@000000000000',
      current: 'claims_draft@000000000000',
    }, 'rd-3b')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('读取失败')
  })

  it('引用格式错误时报输入错误', async () => {
    const dir = await makeCase()
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, {
      caseId: dir,
      previous: 'not-a-ref',
      current: 'claims_draft@000000000000',
    }, 'rd-4')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('格式无效')
  })

  it('空白输入在读取前被拒绝', async () => {
    const ctx = await ctxWith(createResponseDiffTool({ allowCasePath: true }))
    const result = await execute(ctx, { caseId: ' ', previous: 'a', current: 'b' }, 'rd-5')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('caseId 为空')
  })

  it('配置工作根时拒绝带路径的案号', async () => {
    const dir = await makeCase()
    const ctx = await ctxWith(createResponseDiffTool({ cwd: dir, workRoot: 'cases' }))
    const result = await execute(ctx, {
      caseId: '../escape',
      previous: 'claims_draft@000000000000',
      current: 'claims_draft@000000000001',
    }, 'rd-6')
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('案号')
  })
})
