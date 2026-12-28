import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as PatentRule from '../src/index.ts'
import { loadActivationOverrides, PatentRuleAssetError } from '../src/runtime/patent-compliance.ts'
import { parseRulePackManifest } from '../src/runtime/rule-pack.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-rule-policy-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  return root
}

describe('F-PAT-203 rule-pack manifest validation', () => {
  it('normalizes valid domains and rejects empty domains or invalid overrides', () => {
    expect(parseRulePackManifest('base: base\ndomains: [" mechanical ", medical]\noverrides: " ./local "\n')).toEqual({
      base: 'base',
      domains: ['mechanical', 'medical'],
      overrides: './local',
    })
    expect(parseRulePackManifest('base: base').domains).toEqual([])
    for (const yaml of [
      'base: base\ndomains: [""]\n',
      'base: base\ndomains: ["   "]\n',
      'base: base\ndomains: [mechanical, 42]\n',
      'base: base\noverrides: 42\n',
      'base: base\noverrides: {}\n',
      'base: base\noverrides: ""\n',
      'base: base\noverrides: "   "\n',
      'base: base\noverrides: null\n',
    ]) {
      expect(() => parseRulePackManifest(yaml), yaml).toThrow(/清单/)
    }
  })
})

describe('F-PAT-205 activation overrides container validation', () => {
  it('rejects scalar, array and null overrides containers while keeping valid patches', () => {
    for (const content of [
      'overrides: 42\n',
      'overrides: []\n',
      'overrides: nope\n',
      'overrides: null\n',
    ]) {
      const root = fixture({ 'patent/activation-overrides.yaml': content })
      expect(() => loadActivationOverrides(root), content).toThrow(PatentRuleAssetError)
      expect(() => loadActivationOverrides(root), content).toThrow(/overrides 必须是映射/)
    }
    const validRoot = fixture({ 'patent/activation-overrides.yaml': 'overrides:\n  ID1: { action: review }\n' })
    const loaded = loadActivationOverrides(validRoot)
    expect(loaded.byId.get('ID1')?.action).toBe('review')
    expect(loaded.warnings).toEqual([])

    const missingRoot = fixture({ 'patent/activation-overrides.yaml': 'version: 1\n' })
    const missing = loadActivationOverrides(missingRoot)
    expect(missing.byId.size).toBe(0)
    expect(missing.warnings.some(w => w.includes('缺少 overrides 映射'))).toBe(true)
  })

  it('fails plugin mount when the overrides container is invalid', async () => {
    const root = fixture({
      'patent/compliance.yaml': 'rules:\n  - id: C1\n    name: n\n    severity: minor\n    action: warn\n    check: { type: keyword_blocklist, keywords: ["x"] }\n',
      'patent/activation-overrides.yaml': 'overrides: 42\n',
    })
    const ctx = new Context()
    ctx.provide('tools', {} as never)
    await expect(ctx.plugin(PatentRule, {
      rulesDir: root,
      additionalRuleDomains: [],
      gateToolNames: [],
    } as never)).rejects.toThrow(/overrides 必须是映射/)
  })
})
