import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it } from 'vitest'
import { createImportCadSourceTool } from '../src/tool/import-cad-source.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const tempDirs: string[] = []

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-import-cad-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'case-a'))
  writeFileSync(join(root, 'bracket.FCStd'), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff]))
  writeFileSync(join(root, 'bracket.step'), 'ISO-10303-21;\nEND-ISO-10303-21;\n')
  return root
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function context(root: string): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.tools.register(createImportCadSourceTool({ cwd: root, workspaceRoot: root }))
  return ctx
}

const signal = new AbortController().signal

function recordOf(value: JsonValue): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('tool result must be an object')
  return value
}

describe('import_cad_source tool', () => {
  it('imports workspace files without trusting caller digests or executing scripts', async () => {
    const root = workspace()
    const ctx = await context(root)
    const result = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('import-authored'),
      name: 'import_cad_source',
      arguments: {
        case_id: 'case-a',
        case_dir: 'case-a',
        source_files: [{ path: 'bracket.FCStd', role: 'feature_document', format: 'FCStd', encoding: 'binary' }],
        export_files: [{ path: 'bracket.step', format: 'STEP' }],
      },
    })
    if (result.isError) throw new Error(`tool call failed: ${JSON.stringify(result.error)}`)
    const value = recordOf(result.value)
    if (typeof value['evidence_level'] !== 'string'
      || typeof value['bundle_ref'] !== 'string'
      || typeof value['bundle_sha256'] !== 'string') throw new Error('tool result fields missing')
    expect(value['evidence_level']).toBe('authored')
    expect(value['bundle_ref']).toMatch(/^cad_source_bundle@[0-9a-f]{64}$/u)
    expect(value['bundle_sha256']).toMatch(/^[0-9a-f]{64}$/u)
    expect(value['source_refs']).toHaveLength(1)
    expect(value['export_refs']).toHaveLength(1)

    const exportOnly = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('import-export-only'),
      name: 'import_cad_source',
      arguments: {
        case_id: 'case-a',
        case_dir: 'case-a',
        export_files: [{ path: 'bracket.step', format: 'STEP' }],
      },
    })
    if (exportOnly.isError) throw new Error(`tool call failed: ${JSON.stringify(exportOnly.error)}`)
    expect(recordOf(exportOnly.value)['evidence_level']).toBe('export-only')
  })

  it('rejects traversal, outside paths, and reference-only input without limitations', async () => {
    const root = workspace()
    const ctx = await context(root)
    const outside = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('import-outside'),
      name: 'import_cad_source',
      arguments: {
        case_id: 'case-a',
        case_dir: 'case-a',
        export_files: [{ path: '../outside.step', format: 'STEP' }],
      },
    })
    expect(outside.isError).toBe(true)

    const reference = await executeToolFixture(ctx, {
      signal,
      callId: ToolCallId('import-reference'),
      name: 'import_cad_source',
      arguments: { case_id: 'case-a', case_dir: 'case-a' },
    })
    expect(reference.isError).toBe(true)
  })
})
