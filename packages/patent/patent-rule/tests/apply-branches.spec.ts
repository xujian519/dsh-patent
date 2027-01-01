/** Rule-loading branches of the plugin entry: no manifest, extra domains, and a manifest override. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as PatentRule from '../src/index.ts'
import { patentAssetDir } from '../src/asset-location.ts'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'patent-rule-apply-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const MECHANICAL_DOMAIN = join(import.meta.dirname, '..', 'assets', 'rules', 'domains', 'mechanical')

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  return ctx
}

async function mount(config: Partial<PatentRule.Config>): Promise<Context> {
  const ctx = await baseContext()
  await ctx.use(PatentRule, config)
  return ctx
}

async function mountWithWarnLog(config: Partial<PatentRule.Config>): Promise<string[]> {
  const ctx = await baseContext()
  const warnSpy = vi.spyOn(ctx.logger, 'warn')
  await ctx.use(PatentRule, config)
  const logged = warnSpy.mock.calls.map(([message]) => String(message))
  warnSpy.mockRestore()
  return logged
}

describe('patent-rule apply rule loading', () => {
  it('loads the default pack plus explicit extra domains', async () => {
    const ctx = await mount({ additionalRuleDomains: [MECHANICAL_DOMAIN] })
    expect(ctx.get('patentRuleGate')).toBeDefined()
  })

  it('fails load when an explicit additional domain directory is missing or empty (F-PAT-204)', async () => {
    const missing = join(tempDir(), 'missing')
    await expect(mount({ additionalRuleDomains: [MECHANICAL_DOMAIN, missing] }))
      .rejects.toThrow(/附加规则域/)
    await expect(mount({ additionalRuleDomains: [MECHANICAL_DOMAIN, missing] }))
      .rejects.toThrow(/missing/)
    const absoluteMissing = join(tempDir(), 'absolute-missing')
    await expect(mount({ additionalRuleDomains: [absoluteMissing] }))
      .rejects.toThrow(absoluteMissing)
    await expect(mount({ additionalRuleDomains: ['missing-builtin-domain'] }))
      .rejects.toThrow(/预期目录: .*missing-builtin-domain/u)
    const empty = tempDir()
    await expect(mount({ additionalRuleDomains: [empty] }))
      .rejects.toThrow(/无可加载规则文件/)
  })

  it('exposes optional-layer degradation warnings on the published rule gate (F-PAT-204)', async () => {
    const root = tempDir()
    cpSync(patentAssetDir(), join(root, 'patent'), { recursive: true })
    rmSync(join(root, 'patent', 'activation-overrides.yaml'))
    const ctx = await mount({ rulesDir: root })
    const gate = ctx.get('patentRuleGate')
    expect(gate).toBeDefined()
    const result = gate?.process('本发明提供一种数据处理方法。')
    expect(result?.assetWarnings?.join('；')).toContain('未找到激活覆盖资产')
  })

  it('fails load when an explicit additional domain contains a broken rule file', async () => {
    const broken = tempDir()
    writeFileSync(join(broken, 'broken.yaml'), 'rules: not-an-array\n')
    await expect(mount({ additionalRuleDomains: [broken] })).rejects.toThrow(/规则文件加载失败/u)
  })

  it('loads a manifest without a rules directory', async () => {
    const manifestPath = join(tempDir(), 'rules.yaml')
    writeFileSync(manifestPath, 'base: base\n')
    const ctx = await mount({ manifestPath })
    expect(ctx.get('patentRuleGate')).toBeDefined()
  })

  it('warns when an additional domain rule shadows a base rule id', async () => {
    const domain = tempDir()
    writeFileSync(
      join(domain, 'shadow.yaml'),
      [
        'rules:',
        '  shadowed:',
        '    id: PAT-ABS-001',
        '    name: 域内同 id 覆盖',
        '    severity: minor',
        '    action: warn',
        '    check: { type: keyword_blocklist, keywords: ["DUPWORD"] }',
      ].join('\n'),
    )
    const logged = await mountWithWarnLog({ additionalRuleDomains: [domain] })
    expect(logged.some(message => message.includes('PAT-ABS-001') && message.includes('重复'))).toBe(true)
  })

  it('logs non-fatal warnings from an additional domain rule file', async () => {
    const domain = tempDir()
    writeFileSync(
      join(domain, 'partial.yaml'),
      [
        'rules:',
        '  - id: BAD-1',
        '    severity: minor',
        '  - id: GOOD-1',
        '    name: 可用规则',
        '    severity: minor',
        '    action: warn',
        '    check: { type: keyword_blocklist, keywords: ["GOODWORD"] }',
      ].join('\n'),
    )
    const logged = await mountWithWarnLog({ additionalRuleDomains: [domain] })
    expect(logged.some(message => message.includes('BAD-1') && message.includes('缺少 name'))).toBe(true)
  })

  it('loads a manifest with a rules directory', async () => {
    const manifestPath = join(tempDir(), 'rules.yaml')
    writeFileSync(manifestPath, 'base: base\n')
    const ctx = await mount({
      manifestPath,
      rulesDir: join(import.meta.dirname, '..', 'assets', 'rules'),
    })
    expect(ctx.get('patentRuleGate')).toBeDefined()
  })

  it('fails load when an explicitly configured manifest is missing', async () => {
    await expect(mount({
      manifestPath: join(tempDir(), 'missing.yaml'),
    })).rejects.toThrow('显式配置的清单必须可读')
  })

  it('applies activation-overrides.yaml on the manifest path too', async () => {
    const root = tempDir()
    const baseDir = join(root, 'base-pack')
    mkdirSync(baseDir)
    writeFileSync(join(baseDir, 'rules.yaml'), [
      'version: "1.0"',
      'rules:',
      '  - id: ACT-TEST-1',
      '    name: 激活覆盖测试',
      '    severity: minor',
      '    action: warn',
      '    check:',
      '      type: keyword_blocklist',
      '      keywords: ["OVERWORD"]',
    ].join('\n'))
    const manifestPath = join(root, 'rules.yaml')
    writeFileSync(manifestPath, `base: ${baseDir}\n`)

    const tool = defineContentToolFixture({
      name: 'rule_check',
      description: 'rule_check',
      parameters: {},
      async execute(): Promise<ContentBlock[]> { return [{ type: 'text', text: '包含 OVERWORD 的产出' }] },
    })
    const run = async (rulesDir?: string): Promise<Awaited<ReturnType<typeof executeToolFixture>>> => {
      const ctx = await mount({
        manifestPath,
        gateToolNames: ['rule_check'],
        ...(rulesDir !== undefined ? { rulesDir } : {}),
      })
      ctx.tools.register(tool)
      return executeToolFixture(ctx, {
        name: 'rule_check',
        callId: ToolCallId('activation-override'),
        arguments: {},
        signal: new AbortController().signal,
      })
    }

    // 无补丁时规则为 warn：输出门禁不拦截。
    const withoutOverride = await run()
    expect(withoutOverride.isError).toBe(false)

    const rulesDir = tempDir()
    mkdirSync(join(rulesDir, 'patent'))
    writeFileSync(join(rulesDir, 'patent', 'activation-overrides.yaml'), [
      'version: 1',
      'overrides:',
      '  ACT-TEST-1:',
      '    action: block',
    ].join('\n'))
    const withOverride = await run(rulesDir)
    expect(withOverride.isError).toBe(true)
    expect(withOverride.error?.message).toMatch(/专利输出门禁拦截/)
  })
})

describe('patent-rule apply tool parameter lookup', () => {
  const STRUCTURAL_GATE = [{
    tool: 'render_patent_document',
    whenArgs: { template: 'oa-response' },
    ruleIds: ['PR-OA-007'],
    textArgs: ['draft'],
  }]

  it('resolves a structural gate before the composition mounts a root registry', async () => {
    const ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    const warnSpy = vi.spyOn(ctx.logger, 'warn')
    await ctx.use(PatentRule, { structuralGate: STRUCTURAL_GATE })
    const logged = warnSpy.mock.calls.map(([message]) => String(message))
    warnSpy.mockRestore()
    expect(ctx.get('patentRuleGate')).toBeDefined()
    expect(logged.some(message => message.includes('入参 draft 不在'))).toBe(false)
  })

  it('rethrows a tool lookup failure that is not an unavailable registry', async () => {
    const ctx = new Context()
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    vi.spyOn(ctx.tools, 'get').mockImplementation(() => {
      throw new Error('lookup exploded')
    })
    await expect(ctx.use(PatentRule, { structuralGate: STRUCTURAL_GATE })).rejects.toThrow('lookup exploded')
  })
})
