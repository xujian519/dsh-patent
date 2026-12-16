import { describe, expect, it, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { globalAtomRegistry, globalStageHandlerRegistry } from '@deepseek-ai/dsh-patent-core'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as tool from '../src/index.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/** Atoms this package owns; patent-core's built-ins are shared infrastructure. */
const PACKAGE_ATOMS = [
  'slop-gate',
  'tighten',
  'draft-specification',
  'figure-analysis',
  'figure-consistency',
  'spec-check',
  'response-check',
  'response-ledger',
  'eligibility',
  'legal-gaps',
  'admissibility',
]

describe('patent-tools atom effects', () => {
  it('dispose 后撤销本包注册的 atom 与 handler，保留 patent-core 内置', async () => {
    const ctx = trackContext(new Context())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    const key: string = 'sandboxPolicy'
    ctx.provide(key, { workspaceRoot: process.cwd() })
    const fiber = await ctx.plugin(tool, { workflowStageBudget: 32 })
    try {
      for (const name of PACKAGE_ATOMS) {
        expect(globalAtomRegistry.lookup(name)).toBeDefined()
        expect(globalStageHandlerRegistry.lookup(name)).toBeDefined()
      }
    } finally {
      await fiber.dispose()
    }

    for (const name of PACKAGE_ATOMS) {
      expect(globalAtomRegistry.lookup(name)).toBeUndefined()
      expect(globalStageHandlerRegistry.lookup(name)).toBeUndefined()
    }
    expect(globalAtomRegistry.lookup('extract')).toBeDefined()
    expect(globalStageHandlerRegistry.lookup('extract')).toBeDefined()
  })
})
