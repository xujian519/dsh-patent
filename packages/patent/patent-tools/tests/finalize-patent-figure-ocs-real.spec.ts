import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { evaluateFigureEvidence } from '@deepseek-ai/dsh-patent-filing'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import { createFinalizePatentFigureTool } from '../src/tool/finalize-patent-figure.ts'
import { createRecordFigureReviewTool } from '../src/tool/record-figure-review.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { findOpenCadStudio } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { ExportFigurePort } from '../src/figure/inkscape-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import type { ApprovalFace } from '../src/tool/internal/approval-gate.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/**
 * 真实 Open CAD Studio 的草稿定稿端到端 smoke：仅在本机装有 OpenCADStudio 时运行。
 * 真实 OCS 出图 → draft_patent_figure → finalize_patent_figure → record_figure_review
 * 交付审批 → 正式附图证据门（gate=error）通过。
 */

const hasOpenCadStudio = findOpenCadStudio() !== undefined
const signal = new AbortController().signal
const agent = { id: SessionId('agent-1') } as NonNullable<ToolExecutionInput['agent']>

function pipeSubprocess(): SubprocessSpawner {
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0] as string, spec.argv.slice(1), {
        cwd: spec.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stderrText = ''
      child.stderr.on('data', (chunk: Buffer) => { stderrText += chunk.toString('utf8') })
      const done = new Promise<SubprocessOutcome>((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
      })
      const stdinMode = spec.stdio.stdin
      if (stdinMode !== 'pipe') {
        const data = typeof stdinMode === 'object' && stdinMode !== null && 'data' in stdinMode
          ? stdinMode.data
          : undefined
        child.stdin.end(data)
      }
      const stdoutMode = spec.stdio.stdout
      const stdout = stdoutMode === 'pipe' ? child.stdout : undefined
      if (stdout === undefined) child.stdout.resume()
      if (stdoutMode === 'pipe') child.stderr.resume()
      const abort = (): void => {
        child.kill('SIGTERM')
        const killTimer = setTimeout(() => { child.kill('SIGKILL') }, 3_000)
        killTimer.unref()
        child.once('close', () => { clearTimeout(killTimer) })
      }
      if (spec.signal?.aborted === true) abort()
      else spec.signal?.addEventListener('abort', abort, { once: true })
      return {
        stdin: stdinMode === 'pipe' ? child.stdin : undefined,
        stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }) } },
        done,
        terminate: abort,
        waitForExit: () => done.then(() => true),
      }
    },
  }
}

function stubExport(): ExportFigurePort {
  return async (spec) => {
    writeFileSync(spec.outcomePath, 'PNG')
    return { ok: true }
  }
}

const ALLOW_APPROVAL: ApprovalFace = {
  policyOf: () => 'ask',
  request: async () => 'allowed-once',
}

type ToolResult = { isError?: boolean; value?: unknown; content: { type: string; text?: string }[] }

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

async function runTool(ctx: Context, name: string, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name,
    arguments: args,
    agent,
  })
  return result
}

describe.skipIf(!hasOpenCadStudio)('finalize_patent_figure with real OpenCADStudio (needs OpenCADStudio installed)', () => {
  it('drafts with real OCS, finalizes, and passes the formal figure evidence gate', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-finalize-ocs-real-'))
    mkdirSync(join(root, 'case-1'), { recursive: true })
    const ctx = trackContext(new Context())
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.tools.register(createDraftPatentFigureTool({
      cwd: root,
      workRoot: root,
      exportFigure: stubExport(),
      ocs: { subprocess: pipeSubprocess(), renderTimeoutMs: 30_000 },
    }))
    ctx.tools.register(createFinalizePatentFigureTool({ cwd: root, workRoot: root, targetOffice: 'cnipa' }))
    ctx.tools.register(createRecordFigureReviewTool({
      cwd: root,
      workRoot: root,
      issuer: 'host',
      approvalKey: 'test-key',
      approval: () => ALLOW_APPROVAL,
    }))
    try {
      const draft = await runTool(ctx, 'draft_patent_figure', {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: {
          entities: [
            { type: 'polyline', role: 'ink', points: [[0, 0], [100, 0], [100, 60], [0, 60]], closed: true },
            { type: 'hatch', role: 'hatch', boundary: [[10, 10], [40, 10], [40, 30], [10, 30]], pattern: 'ANSI31', patternScale: 1, patternAngleDeg: 45 },
            { type: 'line', role: 'leader', from: [10, 45], to: [30, 45] },
            { type: 'text', role: 'numeral', text: '1', at: [32, 44], heightMm: 4 },
          ],
        },
      }, 'd1')
      if (draft.isError === true) throw new Error(text(draft))

      const finalized = await runTool(ctx, 'finalize_patent_figure', {
        case_id: 'case-1', figure_number: 1, expected_revision: 1, patent_type: 'invention',
      }, 'f1')
      if (finalized.isError === true) throw new Error(text(finalized))
      const value = finalized.value as {
        acceptance_ref: string
        artifact_digest: string
        semantic_digest: string
        delivered_svg_sha256: string
        frozen_page_path: string
        approved_with_errors: boolean
      }
      expect(value.approved_with_errors).toBe(false)

      const review = await runTool(ctx, 'record_figure_review', {
        case_id: 'case-1',
        scope: 'figure-delivery',
        artifact_digest: value.artifact_digest,
        semantic_digest: value.semantic_digest,
        delivered_svg_sha256: value.delivered_svg_sha256,
        acceptance_ref: value.acceptance_ref,
      }, 'r1')
      if (review.isError === true) throw new Error(text(review))
      const acceptedRef = (review.value as { acceptance?: { ref?: string } }).acceptance?.ref
      expect(acceptedRef).toMatch(/^figure_acceptance@[0-9a-f]{64}$/)

      const caseDir = join(root, 'case-1')
      const providers = createFigureCapabilityProviders({ trustedIssuers: ['host'], signatureKey: 'test-key' })
      const evidence = await evaluateFigureEvidence({
        caseDir,
        acceptanceRef: acceptedRef as string,
        figureNumber: 1,
        sourcePaths: [join(root, value.frozen_page_path)],
        gate: 'error',
        providers,
        signal,
      })
      expect(evidence.summary).toMatchObject({
        evidenceGrade: 'draft',
        status: 'passed',
        manualReview: 'approved',
        consistent: true,
        issues: [],
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)
})
