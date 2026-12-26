import { expect, it } from 'vitest'
import { llmNode } from '../../src/graph/domains/shared.ts'
import { DEGRADATION_SUFFIX } from '../../src/graph/degradation.ts'

const outKey = 'structured'

function messageOf(delta: Record<string, unknown>): string | undefined {
  const mark = delta[`${outKey}${DEGRADATION_SUFFIX}`] as { message?: unknown } | undefined
  return mark === undefined ? undefined : String(mark.message)
}

async function run(schema: unknown, value: Record<string, unknown>): Promise<Record<string, unknown>> {
  const node = llmNode({ outputKey: outKey, buildPrompt: () => 'prompt', schema })
  return await node({
    state: {},
    provider: { callLLM: async () => JSON.stringify(value) },
  })
}

it('llmNode schema: non-object schema is ignored instead of rejecting output', async () => {
  for (const schema of ['not-a-schema', null] as const) {
    const delta = await run(schema, { ok: true })
    expect(delta[outKey], String(schema)).toContain('"ok":true')
    expect(delta[`${outKey}${DEGRADATION_SUFFIX}`], String(schema)).toBeUndefined()
  }
})

it('llmNode schema: nested non-object or null property schemas are ignored', async () => {
  const node = llmNode({
    outputKey: outKey,
    buildPrompt: () => 'prompt',
    schema: { properties: { loose: 'not-a-schema', empty: null } },
  })
  const delta = await node({
    state: {},
    provider: { callLLM: async () => JSON.stringify({ loose: 1, empty: ['x'] }) },
  })
  expect(delta[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
})

it('llmNode schema: schema without root type still validates properties', async () => {
  const valid = await run(
    { properties: { name: { type: 'string' } } },
    { name: 'ok' },
  )
  expect(valid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const invalid = await run(
    { properties: { name: { type: 'string' } } },
    { name: 1 },
  )
  expect(messageOf(invalid)).toContain('name 类型不符')
})

it('llmNode schema: array type declarations match and mismatches name each allowed type', async () => {
  const valid = await run({ type: ['object'] }, { a: 1 })
  expect(valid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const mismatch = await run(
    { properties: { value: { type: ['string', 'integer'] } } },
    { value: true },
  )
  expect(messageOf(mismatch)).toContain('需要字符串|整数，实际为 boolean')
})

it('llmNode schema: unknown type names and non-string type entries fall back safely', async () => {
  const unknown = await run({ type: 'grand' }, { a: 1 })
  expect(messageOf(unknown)).toContain('需要grand，实际为 object')

  const nonString = await run({ type: [1] }, { a: 1 })
  expect(messageOf(nonString)).toContain('需要指定类型，实际为 object')
})

it('llmNode schema: type errors describe null and array actual values', async () => {
  const nullMismatch = await run(
    { properties: { value: { type: 'string' } } },
    { value: null },
  )
  expect(messageOf(nullMismatch)).toContain('value 类型不符：需要字符串，实际为 null')
  expect(messageOf(nullMismatch)).toContain('value 类型不符')

  const arrayMismatch = await run(
    { properties: { value: { type: 'object' } } },
    { value: [] },
  )
  expect(messageOf(arrayMismatch)).toContain('value 类型不符：需要对象，实际为 array')
})

it('llmNode schema: number and integer match only finite/whole numbers', async () => {
  const numberValid = await run({ properties: { value: { type: 'number' } } }, { value: 1.5 })
  expect(numberValid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
  const numberMismatch = await run({ properties: { value: { type: 'number' } } }, { value: '1' })
  expect(messageOf(numberMismatch)).toContain('需要数字，实际为 string')

  const integerValid = await run({ properties: { value: { type: 'integer' } } }, { value: 2 })
  expect(integerValid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
  const integerMismatch = await run({ properties: { value: { type: 'integer' } } }, { value: 1.5 })
  expect(messageOf(integerMismatch)).toContain('需要整数，实际为 number')

  const nullValid = await run({ properties: { value: { type: 'null' } } }, { value: null })
  expect(nullValid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
  const nullMismatch = await run({ properties: { value: { type: 'null' } } }, { value: 0 })
  expect(messageOf(nullMismatch)).toContain('需要null，实际为 number')
})

it('llmNode schema: const requires exact equality', async () => {
  const schema = { properties: { kind: { type: 'string', const: 'fixed' } } }
  const valid = await run(schema, { kind: 'fixed' })
  expect(valid[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
  const invalid = await run(schema, { kind: 'other' })
  expect(messageOf(invalid)).toContain('kind 必须等于 "fixed"')
})

it('llmNode schema: string minLength and maxLength enforce both bounds', async () => {
  const minSchema = { properties: { value: { type: 'string', minLength: 2 } } }
  expect(messageOf(await run(minSchema, { value: 'a' }))).toContain('value 至少需要 2 个字符')
  expect((await run(minSchema, { value: 'abc' }))[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const maxSchema = { properties: { value: { type: 'string', maxLength: 2 } } }
  expect(messageOf(await run(maxSchema, { value: 'abc' }))).toContain('value 不得超过 2 个字符')
  expect((await run(maxSchema, { value: 'a' }))[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
})

it('llmNode schema: numeric minimum and maximum enforce inclusive bounds', async () => {
  const minSchema = { properties: { value: { type: 'number', minimum: 1 } } }
  expect(messageOf(await run(minSchema, { value: 0 }))).toContain('value 不得小于 1')
  expect((await run(minSchema, { value: 2 }))[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const maxSchema = { properties: { value: { type: 'number', maximum: 10 } } }
  expect(messageOf(await run(maxSchema, { value: 11 }))).toContain('value 不得大于 10')
  expect((await run(maxSchema, { value: 5 }))[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const noBounds = { properties: { value: { type: 'number' } } }
  expect((await run(noBounds, { value: 5 }))[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
})

it('llmNode schema: arrays without items accept any elements', async () => {
  const delta = await run(
    { properties: { values: { type: 'array' } } },
    { values: [1, 'x', null] },
  )
  expect(delta[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()
})

it('llmNode schema: objects allow extra properties unless additionalProperties is false', async () => {
  const allowed = await run(
    { properties: { known: { type: 'string' } } },
    { known: 'x', extra: 1 },
  )
  expect(allowed[`${outKey}${DEGRADATION_SUFFIX}`]).toBeUndefined()

  const disallowed = await run(
    { properties: { known: { type: 'string' } }, additionalProperties: false },
    { known: 'x', extra: 1 },
  )
  expect(messageOf(disallowed)).toContain('不允许额外字段 extra')
})
