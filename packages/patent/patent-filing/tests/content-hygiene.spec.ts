import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CONTENT_HYGIENE_POLICY_VERSION,
  contentHygienePolicyDigest,
  isBibliographicPlaceholder,
  loadContentHygienePolicyFile,
  loadDefaultContentHygienePolicy,
  resolveContentHygienePolicy,
  validateContentHygienePolicy,
} from '../src/filing/content-hygiene.ts'
import { defaultContentHygienePath } from '../src/filing/assets.ts'

describe('content hygiene policy', () => {
  it('loads the shared default JSON and computes a stable digest', () => {
    const policy = loadDefaultContentHygienePolicy()
    expect(policy.version).toBe(CONTENT_HYGIENE_POLICY_VERSION)
    expect(policy.internalTraces).toContain('内部复核稿')
    expect(policy.bodyPlaceholders).toContain('待补录')
    expect(policy.bibliographicPlaceholders).toContain('____')
    expect(policy.effectSourceHints).toContain('估算')
    const resolved = resolveContentHygienePolicy()
    expect(resolved.policy).toEqual(policy)
    expect(resolved.digest).toBe(contentHygienePolicyDigest(policy))
    expect(resolved.digest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(JSON.parse(resolved.text)).toEqual(policy)
  })

  it('applies category overrides with trimming and deduplication', () => {
    const resolved = resolveContentHygienePolicy({
      internalTraces: [' 秘密标记 ', '秘密标记', '另一标记'],
      bodyPlaceholders: ['待填'],
    })
    expect(resolved.policy.internalTraces).toEqual(['秘密标记', '另一标记'])
    expect(resolved.policy.bodyPlaceholders).toEqual(['待填'])
    expect(resolved.policy.effectSourceHints).toContain('估算')
    expect(isBibliographicPlaceholder('待补录', resolved.policy)).toBe(true)
    expect(isBibliographicPlaceholder('示例申请人', resolved.policy)).toBe(false)
  })

  it('loads a policy from an explicit file path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-hygiene-'))
    const path = join(dir, 'policy.json')
    writeFileSync(path, JSON.stringify({
      version: 1,
      internalTraces: ['x'],
      bodyPlaceholders: [],
      bibliographicPlaceholders: [],
      effectSourceHints: [],
    }))
    expect(loadContentHygienePolicyFile(path)).toMatchObject({ version: 1, internalTraces: ['x'] })
  })

  it('rejects invalid policy shapes and overrides', () => {
    expect(() => validateContentHygienePolicy(null)).toThrow(/JSON 对象/)
    expect(() => validateContentHygienePolicy([])).toThrow(/JSON 对象/)
    expect(() => loadContentHygienePolicyFile(join(tmpdir(), 'missing-hygiene-policy.json'))).toThrow(/无法读取内容卫生策略/)
    const dir = mkdtempSync(join(tmpdir(), 'dsh-hygiene-bad-'))
    const broken = join(dir, 'broken.json')
    writeFileSync(broken, '{')
    expect(() => loadContentHygienePolicyFile(broken)).toThrow(/不是合法 JSON/)
    const base = {
      version: 1,
      internalTraces: ['a'],
      bodyPlaceholders: ['b'],
      bibliographicPlaceholders: ['c'],
      effectSourceHints: ['d'],
    }
    expect(() => validateContentHygienePolicy({ ...base, version: 2 })).toThrow(/版本/)
    expect(() => validateContentHygienePolicy({ ...base, extra: [] })).toThrow(/未知字段/)
    expect(() => validateContentHygienePolicy({ ...base, internalTraces: 'x' })).toThrow(/字符串数组/)
    expect(() => validateContentHygienePolicy({ ...base, bodyPlaceholders: [' '] })).toThrow(/空词条/)
    expect(() => validateContentHygienePolicy({ ...base, effectSourceHints: [1] })).toThrow(/空词条/)
    expect(() => resolveContentHygienePolicy({ unknown: ['a'] })).toThrow(/未知字段/)
    expect(() => resolveContentHygienePolicy({ internalTraces: [''] })).toThrow(/空词条/)
    expect(defaultContentHygienePath()).toMatch(/content-hygiene\.json$/u)
  })
})
