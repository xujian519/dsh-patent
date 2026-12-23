import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as methodology from '../src/index.ts'

const testToolSignal = new AbortController().signal

/**
 * Join the text content blocks of a tool result.
 * @param result - the fixture result carrying content blocks.
 * @returns the concatenated text.
 */
export function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/**
 * Execute a tool through the tool testkit.
 * @param host - the context registering the tool.
 * @param name - registered tool name.
 * @param args - tool arguments.
 * @param callLabel - label used as the tool call id.
 * @returns the fixture result.
 */
export function execute(host: Context, name: string, args: unknown, callLabel: string) {
  return executeToolFixture(host, { signal: testToolSignal, callId: ToolCallId(callLabel), name, arguments: args })
}

/**
 * Boot the method plugins the triz tool depends on and load this package.
 * @param config - plugin config passed to the methodology plugin.
 * @returns the booted context.
 */
export async function setupPlugin(config: Record<string, unknown> = {}): Promise<Context> {
  const host = new Context()
  await host.plugin(MemorySessionDataService)
  await host.plugin(SessionProjectionRegistry)
  await host.plugin(SystemPrompt)
  await host.plugin(ToolRuntime)
  await host.plugin(NativeToolRegistry)

  await host.plugin(methodology, config)
  return host
}
