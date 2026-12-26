import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSpan } from '@deepseek-ai/dsh-patent-core'
import { loadEvidenceRulesEngine } from '../src/evidence-rule-loader.ts'

function span(overrides: Partial<ReturnType<typeof createSpan>> & { snippet?: string }): ReturnType<typeof createSpan> {
  return createSpan({ snippet: '', direction: 'neutral', ...overrides })
}

it('loadEvidenceRulesEngine：默认无 ruleDirs 时降级为默认权重（P4.1 接线前）', () => {
  const { engine, source, warnings } = loadEvidenceRulesEngine()
  expect(source).toBeNull()
  expect(engine.getRules().length).toBe(0)
  expect(warnings.length > 0).toBeTruthy()
})

it('loadEvidenceRulesEngine：传入 ruleDirs 加载 YAML 资产（P4.1 接线路径）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-rules-'))
  writeFileSync(
    join(dir, 'evidence-rules.yaml'),
    `weights:
  relevance: 0.5
  legality: 0.25
  authenticity: 0.25
rules:
  - ruleId: EVI-011
    name: 域外证据审查规则
    description: d
    severity: major
    action: notify
    evidenceType: overseas
    check:
      type: overseas
      method: multi_condition
      conditions:
        - evidence_notarized
        - evidence_translated
`,
  )
  try {
    const { engine, source } = loadEvidenceRulesEngine([dir])
    expect(source).not.toBeNull()
    const j = engine.judge(span({ snippet: '域外证据' }), undefined, 'overseas', {
      notarized: true,
      translated: true,
    })
    expect(j.rulesApplied.find(r => r.ruleId === 'EVI-011')?.satisfied).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('loadEvidenceRulesEngine：证据规则路径为目录时读文件失败', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-rules-dir-'))
  mkdirSync(join(dir, 'evidence-rules.yaml'))
  try {
    const { engine, source, warnings } = loadEvidenceRulesEngine([dir])
    expect(source).toBeNull()
    expect(engine.getRules().length).toBe(0)
    expect(warnings.some(w => w.includes('加载失败'))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('loadEvidenceRulesEngine：规则文件不存在时继续下一个目录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-rules-empty-'))
  try {
    const { source, warnings } = loadEvidenceRulesEngine([dir])
    expect(source).toBeNull()
    expect(warnings.some(w => w.includes('未找到证据规则资产'))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
