import { expect, it } from 'vitest'
import { createLlmModelPort } from '@deepseek-ai/dsh-patent-core'
import { GenerateOptions, LlmFailure, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'

it('model-port：assistant 消息与 temperature/maxTokens 缺省透传', async () => {
  let captured: GenerateOptions | undefined
  const stream = async function* (options: GenerateOptions): AsyncGenerator<StreamChunk> {
    captured = options
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const port = createLlmModelPort(stream, { provider: 'p', model: 'm' })
  const events = []
  for await (const event of port.stream({ messages: [{ role: 'assistant', content: '答' }] })) {
    events.push(event)
  }
  expect(captured!.messages[0]!.role).toBe('assistant')
  expect(captured!.messages[0]!.content).toEqual([{ type: 'text', text: '答' }])
  expect(captured!.messages[0]!.source).toEqual({ kind: 'model', provider: 'p', model: 'm' })
  expect(captured!.temperature).toBeUndefined()
  expect(captured!.maxTokens).toBeUndefined()
  expect(events).toEqual([{ type: 'done' }])
})

it('model-port：temperature/maxTokens 透传与 usage 部分字段', async () => {
  let captured: GenerateOptions | undefined
  const stream = async function* (options: GenerateOptions): AsyncGenerator<StreamChunk> {
    captured = options
    yield { type: 'usage', usage: { inputTokens: 5 } as TokenUsage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const port = createLlmModelPort(stream, { provider: 'p', model: 'm', temperature: 0.3, maxTokens: 200 })
  const events = []
  for await (const event of port.stream({ messages: [{ role: 'user', content: 'x' }], temperature: 0.1 })) {
    events.push(event)
  }
  expect(captured!.temperature).toBe(0.1) // 逐调用覆盖端口默认
  expect(captured!.maxTokens).toBe(200)
  expect(events).toEqual([{ type: 'done', usage: { inputTokens: 5 } }])

  const outputOnly = async function* (): AsyncGenerator<StreamChunk> {
    yield { type: 'usage', usage: { outputTokens: 7 } as TokenUsage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const port2 = createLlmModelPort(outputOnly, { provider: 'p', model: 'm' })
  const events2 = []
  for await (const event of port2.stream({ messages: [{ role: 'user', content: 'x' }] })) events2.push(event)
  expect(events2).toEqual([{ type: 'done', usage: { outputTokens: 7 } }])
})

it('model-port：error finish 无 code 与流缺 finish 的兜底 done', async () => {
  const errorStream = async function* (): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'down' } as LlmFailure } }
  }
  const port = createLlmModelPort(errorStream, { provider: 'p', model: 'm' })
  await expect(async () => {
    for await (const _ of port.stream({ messages: [{ role: 'user', content: 'x' }] })) void _
  }).rejects.toThrow('down')

  const bareStream = async function* (): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 't' }
  }
  const port2 = createLlmModelPort(bareStream, { provider: 'p', model: 'm' })
  const events = []
  for await (const event of port2.stream({ messages: [{ role: 'user', content: 'x' }] })) events.push(event)
  expect(events).toEqual([{ type: 'delta', text: 't' }, { type: 'done' }])
})

it('model-port：signal 透传至 GenerateOptions', async () => {
  let captured: GenerateOptions | undefined
  const stream = async function* (options: GenerateOptions): AsyncGenerator<StreamChunk> {
    captured = options
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const port = createLlmModelPort(stream, { provider: 'p', model: 'm' })
  const controller = new AbortController()
  for await (const _ of port.stream({ messages: [{ role: 'user', content: 'x' }] }, controller.signal)) void _
  expect(captured!.signal).toBe(controller.signal)
})
