/**
 * The service turns an absent shipped asset into a fail-loud install error at
 * the first query: an empty anchor list would read as "no precedent on this
 * point", which is a different claim from "the installation is incomplete".
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/case-anchors/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/case-anchors/index.ts')>()
  return { ...actual, resolveCaseAnchorAssetPath: () => undefined }
})

import { Context } from '@deepseek-ai/cordis'
import PatentKnowledge from '@deepseek-ai/dsh-patent-knowledge'

describe('case anchors without the shipped asset', () => {
  it('fails loud on the first query', async () => {
    const ctx = new Context()
    await ctx.plugin(PatentKnowledge, { knowledgeDir: '/tmp/patent-knowledge-anchors-missing' })
    expect(() => ctx.patentKnowledge.caseAnchorSearch()).toThrow(/case-anchors\.json 缺失/)
  })
})
