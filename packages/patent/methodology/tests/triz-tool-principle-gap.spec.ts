// The shipped matrix only contains principle numbers 1-40 and every one of
// those resolves, so the tool's undefined-principle guard is unreachable
// through real data. Mock the data seam to prove the tool reports an unknown
// principle id as a data error instead of silently misreporting a matrix gap.
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as methodology from '../src/index.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'

vi.mock('../src/data.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/data.ts')>()
  return {
    ...actual,
    lookupMatrixCell: vi.fn(() => [999]),
    principleById: vi.fn(() => undefined),
  }
})

const testToolSignal = new AbortController().signal

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

function execute(host: Context, name: string, args: unknown, callLabel: string) {
  return executeToolFixture(host, { signal: testToolSignal, callId: ToolCallId(callLabel), name, arguments: args })
}

async function setupPlugin(config: Record<string, unknown> = {}): Promise<Context> {
  const host = new Context()
  await host.plugin(MemorySessionDataService)
  await host.plugin(SessionProjectionRegistry)
  await host.plugin(SystemPrompt)
  await host.plugin(ToolRuntime)
  await host.plugin(NativeToolRegistry)

  await host.plugin(methodology, config)
  return host
}

describe('triz tool with an unresolvable principle id from the data seam', () => {
  it('fails loudly instead of misreporting an empty matrix gap', async () => {
    const host = await setupPlugin()
    const result = await execute(host, 'triz', { improving: 14, worsening: 1 }, 'unknown-principle')
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ name: 'TrizToolError', code: 'triz_data_invalid' })
    expect(text(result)).toContain('unknown inventive principles: 999')
  })
})
