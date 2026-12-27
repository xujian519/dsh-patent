import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import PatentCase, {
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import * as PatentDocument from '@deepseek-ai/dsh-patent-document'
import * as PatentFiling from '@deepseek-ai/dsh-patent-filing'
import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import * as PatentLaw from '@deepseek-ai/dsh-patent-law'
import * as PatentRule from '@deepseek-ai/dsh-patent-rule'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import {
  SubprocessRuntime,
  type SubprocessHandle,
  type SubprocessOutputReader,
  type SubprocessSpawnSpec,
  type SubprocessTerminalEnvironment,
  type SubprocessTerminalHandle,
  type SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { fixtureDocx } from './docx-fixture.ts'
import { registerPatentTools } from '../src/wiring.ts'

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const figureResourceId = 'resource_11111111111111111111111111111111' as ResourceId
const figureRevisionId = 'revision_11111111111111111111111111111111' as RevisionId
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-stage2-acceptance',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const roots: string[] = []
const contexts: Context[] = []
let sequence = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function operation(action = 'test.write', restrictionGeneration = 0) {
  sequence += 1
  return {
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration,
    action,
  }
}

function record(kind: string, body: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: '2026-12-22T00:00:00.000Z',
    producer: producerRecord,
    body,
  }
}

function draftFixture(title = '一种检测装置', body = '实施例1：包括壳体，检测精度提高。'): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title,
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理机构',
      date: '2026-12-22',
    },
    claims: ['一种检测装置，其特征在于，包括壳体。'],
    abstract: ['本发明公开一种检测装置，包括壳体。'],
    figureFiles: [],
    patentType: 'invention',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
      summary: [{
        kind: 'paragraph',
        text: '根据《专利法》第26条第3款，本发明要解决的技术问题是现有检测装置精度不足。本发明提供一种检测装置，包括壳体。本发明的有益效果是：检测精度提高。',
      }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: body }],
    },
  }
}

const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 3,
  upstream_numbering_seen: 0,
  template_style: {
    section_count: 5,
    eastAsia: '宋体',
    ascii: 'Times New Roman',
    cs: 'Times New Roman',
    size_pt: 12,
    line_spacing: 1.5,
    first_line_indent: 0,
    sizes_pt: [12],
    line_spacings: [1.5],
  },
})

const VERIFY_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 1,
    numbering: '1..3',
    tables: 0,
    figures: 0,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

function stdoutHandle(stdout: string): SubprocessHandle {
  const reader = (text: string): SubprocessOutputReader => ({
    readFrom: (from: number) => ({ text: text.slice(from), nextOffset: text.length, lossy: false }),
  })
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: { stdout: reader(stdout), stderr: reader('') },
    done: Promise.resolve({ exitCode: 0, signal: null }),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

class Stage2ModelAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const prompt = options.messages.map(message =>
      message.content.map(block => block.type === 'text' ? block.text : '').join('\n')).join('\n')
    let text = '{}'
    if (prompt.includes('你是不利方的专利审查员')) {
      text = JSON.stringify({ disputes: [], notes: '通过' })
    } else if (prompt.includes('充分公开，能够实现')) {
      text = JSON.stringify({
        records: [{
          feature_id: 'C1F1',
          quote: '包括壳体',
          embodiment_id: '实施例1',
          parameter_or_effect: '检测精度提高',
          enabled: true,
        }],
        notes: '支持',
      })
    } else if (prompt.includes('概括范围得到说明书支持')) {
      text = JSON.stringify({
        records: [{
          claim_no: 1,
          generalization: '检测装置',
          quote: '包括壳体',
          parallel_lower_levels: ['包括壳体'],
          all_parallel_same_effect: true,
          defect: 'none',
          reason: '实施例1支持',
        }],
        notes: '支持',
      })
    }
    options.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class FilingEngineStub extends SubprocessRuntime {
  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const argv = spec.argv
    const script = argv[1] ?? ''
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      const contentPath = argv[argv.indexOf('--content') + 1]
      if (out === undefined || contentPath === undefined) {
        throw new Error('build.py 缺少 --content 或 --out')
      }
      const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures?: string[] }
      const figures = content.figures ?? []
      writeFileSync(out, fixtureDocx(figures.map(path => new Uint8Array(readFileSync(path)))))
      return stdoutHandle(BUILD_REPORT)
    }
    if (script.endsWith('verify.py')) {
      const profile = argv[argv.indexOf('--delivery-profile') + 1] ?? 'review'
      const policyDigest = argv[argv.indexOf('--content-policy-sha256') + 1] ?? ''
      const report = JSON.parse(VERIFY_REPORT) as { info: Record<string, unknown> }
      return stdoutHandle(JSON.stringify({
        ...report,
        info: {
          ...report.info,
          content_hygiene: {
            delivery_profile: profile,
            policy_digest: policyDigest,
            internalTraces: [],
            bodyPlaceholders: [],
            bibliographicPlaceholders: [],
            effectSourceHints: [],
          },
        },
      }))
    }
    throw new Error(`意外的子进程：${argv.join(' ')}`)
  }

  override resolveExecutable(): Promise<string> {
    return Promise.resolve('/usr/bin/python3')
  }

  override terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }

  override spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return Promise.reject(new Error('本用例不分配终端'))
  }
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-stage2-acceptance-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-stage2-acceptance-device-'))
  roots.push(workspace, deviceRoot)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['mock'], new Stage2ModelAdapter())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  await ctx.plugin(PatentCasePolicy, { workspaces: [workspace] })
  await ctx.plugin(PatentRule, {
    rulesDir: '',
    deliveryGate: [{ tool: 'build_patent_filing', requires: ['rule_check', 'law_verify'] }],
  })
  await ctx.plugin(PatentLaw, PatentLaw.Config({
    cnlawEnabled: false,
    cnlawSearchUrl: 'http://127.0.0.1:8100',
    cnlawGraphUrl: 'http://127.0.0.1:8001',
    onMismatch: 'warn',
    onUnmatched: 'warn',
    onOutOfRange: 'block',
    onNotIndexed: 'warn',
    onUnverified: 'warn',
    propositionSupport: 0.35,
  }))
  new FilingEngineStub(ctx)
  await ctx.plugin(PatentDocument, {})
  await ctx.plugin(PatentFiling, {
    workbenchCaseRoot: workspace,
    timeoutMs: 10_000,
  })
  const sandboxKey: string = 'sandboxPolicy'
  ctx.provide(sandboxKey, { workspaceRoot: workspace })
  const approvalKey: string = 'approval'
  ctx.provide(approvalKey, {
    policyOf: () => 'ask',
    request: async () => 'allowed-once',
  })
  registerPatentTools(ctx, {
    provider: 'mock',
    model: 'mock',
    workbenchCaseRoot: workspace,
    workflowStageBudget: 32,
    figureApprovalIssuer: 'dsh-patent',
    figureApprovalKey: 'secret',
    figureMinFontMm: 2,
    provideFigureCapabilities: true,
  })
  const host = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation('case.create'))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const projectionBytes = new TextEncoder().encode('{}')
  const projectionObject = await host.putCaseObject(create.context, workspace, projectionBytes)
  const resource = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(resource.context, workspace, record('case.resource', {
    resourceId: figureResourceId,
    scope: 'shared',
    domainType: 'patent.figure.workbench',
    operationId: resource.context.operationId,
  }))
  const revision = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(revision.context, workspace, record('case.revision', {
    revisionId: figureRevisionId,
    resourceId: figureResourceId,
    parentRevisionIds: [],
    snapshotDigest: projectionObject.digest,
    mediaType: 'application/json',
    byteLength: projectionBytes.byteLength,
    domainRecordIds: [],
  }))
  const commit = await ctx.patentCase.beginOperation(operation())
  await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
    operationId: commit.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
  const agent = await createTestAgent(ctx,
    brandString<SessionId>('stage2-managed-agent'),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
  await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
  return { ctx, workspace, host, agent }
}

async function call(
  ctx: Context,
  agent: Agent | undefined,
  name: string,
  args: Record<string, unknown>,
  callId: string,
) {
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: brandString<ToolCallId>(callId),
      name,
      arguments: JSON.stringify(args),
    }],
    ...(agent === undefined ? {} : { agent }),
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error('probe returned no result')
  return result
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object result')
  }
  return value as Record<string, unknown>
}

function successfulValue(result: Awaited<ReturnType<typeof call>>) {
  if (result.isError) {
    throw new Error(result.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
  }
  return objectOf(result.value)
}

describe('stage 2 managed filing acceptance', () => {
  it('runs review and formal through real case gates, then logs only a committed materialized output', async () => {
    const { ctx, workspace, host, agent } = await fixture()
    const saved = successfulValue(await call(ctx, agent, 'save_patent_filing_draft', {
      caseId: String(matterId),
      draft: draftFixture(),
    }, 'acceptance-save-draft'))
    const draftResourceId = String(saved.resourceId)
    const draftRevisionId = String(saved.revisionId)
    expect(draftResourceId).toMatch(/^resource_[0-9a-f]{32}$/u)
    expect(draftRevisionId).toMatch(/^revision_[0-9a-f]{32}$/u)

    const beforeCommit = await call(ctx, agent, 'matter_log_append', {
      case_dir: String(matterId),
      action: '交付',
      artifacts: ['05-交付/申请文件.docx'],
      changes: '初稿',
    }, 'acceptance-log-before-commit')
    expect(beforeCommit).toMatchObject({ isError: true })
    expect(existsSync(join(workspace, '_matter-log.md'))).toBe(false)

    const draftText = filingTextsFromDraft(draftFixture()).text
    expect(await call(ctx, agent, 'rule_check', { text: draftText, scope: 'patent-drafting' }, 'acceptance-rule-v1'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'law_verify', { text: draftText }, 'acceptance-law-v1'))
      .toMatchObject({ isError: false })

    const review = successfulValue(await call(ctx, agent, 'build_patent_filing', {
      outputName: 'review-doc',
    }, 'acceptance-review-v1'))
    const reviewCandidate = objectOf(review.candidate)
    const reviewDocx = objectOf(review.docx)
    const reviewResult = objectOf(review.result)
    expect(reviewResult.deliveryProfile).toBe('review')
    expect(reviewResult.draftDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(existsSync(join(workspace, 'data'))).toBe(false)

    const workflow = successfulValue(await call(ctx, agent, 'patent_workflow_run', {
      manifestId: 'patent_filing_review_v1',
      caseId: String(matterId),
      input: '',
    }, 'acceptance-workflow-review'))
    const filingReview = objectOf(workflow.filingReview)
    const filingReviewRef = String(filingReview.receiptRef)
    expect(filingReviewRef).toMatch(/^filing_review@[0-9a-f]{64}$/u)

    const signing = successfulValue(await call(ctx, agent, 'record_figure_review', {
      case_id: String(matterId),
      scope: 'filing-formal',
      draft_digest: String(reviewResult.draftDigest),
    }, 'acceptance-signing'))
    const signingReceiptRef = String(signing.receipt_ref)
    expect(signingReceiptRef).toMatch(/^figure_review@[0-9a-f]{64}$/u)

    const formal = successfulValue(await call(ctx, agent, 'build_patent_filing', {
      outputName: 'formal-doc',
      deliveryProfile: 'formal',
      filing_review_ref: filingReviewRef,
      signing_receipt_ref: signingReceiptRef,
    }, 'acceptance-formal'))
    const formalResult = objectOf(formal.result)
    expect(formalResult.deliveryProfile).toBe('formal')
    const formalValidation = objectOf(formal.validation)
    expect(formalValidation.validationId).toBeTruthy()
    expect(formalValidation.restrictionGeneration).toBe(0)
    const validations = (await ctx.patentCase.readCaseProjection(workspace, matterId)).records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.validation' ? [state.record.body] : [])
    expect(validations.map(body => body.capability)).toEqual(expect.arrayContaining([
      'patent.rule_check',
      'patent.law_verify',
      'patent.filing.review',
      'patent.filing.formal.joint',
    ]))

    const updated = successfulValue(await call(ctx, agent, 'save_patent_filing_draft', {
      caseId: String(matterId),
      draft_resource_id: draftResourceId,
      draft_revision_id: draftRevisionId,
      draft: draftFixture('一种改进的检测装置', '实施例1：包括壳体与传感器，检测精度进一步提高。'),
    }, 'acceptance-save-draft-v2'))
    const updatedRevisionId = String(updated.revisionId)
    const stale = await call(ctx, agent, 'build_patent_filing', {
      outputName: 'review-doc-v2',
    }, 'acceptance-review-stale')
    expect(stale).toMatchObject({ isError: true, error: { info: { code: 'DEPENDENCY_STALE' } } })

    const updatedText = filingTextsFromDraft(draftFixture('一种改进的检测装置', '实施例1：包括壳体与传感器，检测精度进一步提高。')).text
    expect(await call(ctx, agent, 'rule_check', { text: updatedText, scope: 'patent-drafting' }, 'acceptance-rule-v2'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'law_verify', { text: updatedText }, 'acceptance-law-v2'))
      .toMatchObject({ isError: false })
    const fresh = successfulValue(await call(ctx, agent, 'build_patent_filing', {
      outputName: 'review-doc-v2',
    }, 'acceptance-review-v2'))
    const freshCandidate = objectOf(fresh.candidate)
    expect(String(freshCandidate.candidateId)).not.toBe(String(reviewCandidate.candidateId))
    expect(updatedRevisionId).not.toBe(draftRevisionId)

    const action = await call(ctx, agent, 'render_patent_document', {
      template: 'claims-spec',
      draft: {},
      outputName: 'legacy-doc',
    }, 'acceptance-render-denied')
    expect(action).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })

    const outputResourceId = brandString<ResourceId>('resource_22222222222222222222222222222222')
    const outputRevisionId = brandString<RevisionId>('revision_22222222222222222222222222222222')
    const docxBytes = new TextEncoder().encode('managed output bytes')
    const objectOperation = await ctx.patentCase.beginOperation(operation())
    const docxObject = await host.putCaseObject(objectOperation.context, workspace, docxBytes)
    const outputResource = await ctx.patentCase.beginOperation(operation())
    await host.putCaseRecord(outputResource.context, workspace, record('case.resource', {
      resourceId: outputResourceId,
      scope: 'shared',
      domainType: 'patent.filing.output',
      operationId: outputResource.context.operationId,
    }))
    const outputRevision = await ctx.patentCase.beginOperation(operation())
    await host.putCaseRecord(outputRevision.context, workspace, record('case.revision', {
      revisionId: outputRevisionId,
      resourceId: outputResourceId,
      parentRevisionIds: [],
      snapshotDigest: docxObject.digest,
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      byteLength: docxBytes.byteLength,
      domainRecordIds: [],
    }))
    const outputCommit = await ctx.patentCase.beginOperation(operation())
    await host.publishCaseCommit(outputCommit.context, workspace, record('case.commit', {
      operationId: outputCommit.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: outputResourceId, revisionId: outputRevisionId }],
      recordRefs: [String(reviewCandidate.candidateRecordId)],
      restrictionGeneration: 0,
    }))
    const materialize = await ctx.patentCase.beginOperation(operation())
    await ctx.patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId: outputResourceId,
      revisionId: outputRevisionId,
      relativePath: '05-交付/申请文件.docx',
    })
    const logged = successfulValue(await call(ctx, agent, 'matter_log_append', {
      case_dir: String(matterId),
      action: '交付',
      artifacts: ['05-交付/申请文件.docx'],
      changes: '提交待确认稿',
    }, 'acceptance-log-after-commit'))
    expect(String(logged.logPath)).toBe(join(workspace, '_matter-log.md'))
    const logText = await readFile(join(workspace, '_matter-log.md'), 'utf8')
    expect(logText).toContain('提交待确认稿')
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.some(state =>
      state.status === 'valid' && state.record.kind === 'patent.matter.event')).toBe(true)
    expect(String(reviewDocx.digest)).toBeTruthy()

    const restriction = await ctx.patentCase.beginOperation(operation('case.restriction', 0))
    await host.putCaseRecord(restriction.context, workspace, record('case.restriction', {
      restrictionId: `restriction_${'1'.repeat(32)}`,
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'acceptance-network-only', effect: 'deny', action: 'network.fetch' }],
      operationId: restriction.context.operationId,
    }))
    const restricted = await call(ctx, agent, 'build_patent_filing', {
      outputName: 'review-doc-restricted',
    }, 'acceptance-review-restricted')
    expect(restricted).toMatchObject({ isError: true, error: { info: { code: 'DEPENDENCY_STALE' } } })
    expect(await call(ctx, agent, 'rule_check', { text: updatedText, scope: 'patent-drafting' }, 'acceptance-rule-restricted'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'law_verify', { text: updatedText }, 'acceptance-law-restricted'))
      .toMatchObject({ isError: false })
    const recovered = successfulValue(await call(ctx, agent, 'build_patent_filing', {
      outputName: 'review-doc-restricted',
    }, 'acceptance-review-recovered'))
    expect(objectOf(recovered.validation).restrictionGeneration).toBe(1)
  }, 60_000)

  it('rejects a default-scope rule_check for managed filing until a drafting scope covers the draft', async () => {
    const { ctx, agent } = await fixture()
    successfulValue(await call(ctx, agent, 'save_patent_filing_draft', {
      caseId: String(matterId),
      draft: draftFixture(),
    }, 'scope-save-draft'))
    const draftText = filingTextsFromDraft(draftFixture()).text
    expect(await call(ctx, agent, 'rule_check', { text: draftText }, 'scope-default-rule'))
      .toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'law_verify', { text: draftText }, 'scope-law'))
      .toMatchObject({ isError: false })
    const denied = await call(ctx, agent, 'build_patent_filing', {
      outputName: 'scope-denied',
    }, 'scope-build-denied')
    expect(denied).toMatchObject({ isError: true, error: { info: { code: 'DEPENDENCY_STALE' } } })
    expect(JSON.stringify(denied)).toContain('rule_check 记录已失效')
    expect(JSON.stringify(denied)).toContain('input-refs')
    expect(await call(ctx, agent, 'rule_check', { text: draftText, scope: 'patent-drafting' }, 'scope-drafting-rule'))
      .toMatchObject({ isError: false })
    successfulValue(await call(ctx, agent, 'build_patent_filing', {
      outputName: 'scope-allowed',
    }, 'scope-build-allowed'))
  }, 60_000)
})
