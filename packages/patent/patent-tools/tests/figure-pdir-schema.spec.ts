import { describe, expect, it } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  PdirPayloadSchemaError,
  assertPayloadMatchesSchema,
} from '../src/figure/pdir/index.ts'
import type { FigureTypePayloadSchema } from '../src/figure/pdir.ts'

/** M1-1：payload schema 校验器的关键字语义与失败路径。 */

/** 断言 schema 接受值。 */
function accepts(schema: FigureTypePayloadSchema, value: unknown): void {
  expect(() => {
    assertPayloadMatchesSchema(schema, value, 'test')
  }).not.toThrow()
}

/** 断言 schema 拒绝值，并返回错误。 */
function rejects(schema: FigureTypePayloadSchema, value: unknown): PdirPayloadSchemaError {
  try {
    assertPayloadMatchesSchema(schema, value, 'test')
  } catch (error) {
    expect(error).toBeInstanceOf(PdirPayloadSchemaError)
    return error as PdirPayloadSchemaError
  }
  throw new Error('expected schema rejection')
}

describe('payload JSON Schema 校验器', () => {
  it('checks every supported primitive type', () => {
    accepts({ type: 'object' }, {})
    expect(rejects({ type: 'object' }, []).message).toContain('必须是对象')
    accepts({ type: 'array' }, [])
    expect(rejects({ type: 'array' }, {}).message).toContain('必须是数组')
    accepts({ type: 'string' }, '')
    expect(rejects({ type: 'string' }, 1).message).toContain('必须是字符串')
    accepts({ type: 'number' }, 1.5)
    expect(rejects({ type: 'number' }, '1').message).toContain('必须是有限数字')
    expect(rejects({ type: 'number' }, Number.POSITIVE_INFINITY).message).toContain('必须是有限数字')
    accepts({ type: 'integer' }, 1)
    expect(rejects({ type: 'integer' }, 1.5).message).toContain('必须是整数')
    expect(rejects({ type: 'integer' }, '1').message).toContain('必须是整数')
    accepts({ type: 'boolean' }, true)
    expect(rejects({ type: 'boolean' }, 1).message).toContain('必须是布尔值')
  })

  it('rejects malformed schemas instead of ignoring keywords', () => {
    expect(rejects({ type: 'null' }, null).message).toContain('未支持的 type')
    expect(rejects({ unknown: true }, {}).message).toContain('未支持的 schema 关键字')
    expect(rejects({ type: 1 }, {}).message).toContain('type 必须是字符串')
    expect(rejects({ type: 'object', properties: { a: true } }, { a: 1 }).message).toContain('schema 必须是对象')
    expect(rejects({ type: 'object', properties: [] }, {}).message).toContain('properties 必须是对象')
    expect(rejects({ type: 'object', required: 'a' }, {}).message).toContain('required 必须是数组')
    expect(rejects({ type: 'object', required: [1] }, {}).message).toContain('required 的条目必须是字符串')
    expect(rejects({ type: 'array', minItems: '1' }, []).message).toContain('minItems 必须是有限数字')
    expect(rejects({ type: 'array', maxItems: '1' }, []).message).toContain('maxItems 必须是有限数字')
    expect(rejects({ type: 'string', minLength: '1' }, '').message).toContain('minLength 必须是有限数字')
    expect(rejects({ type: 'string', maxLength: '1' }, '').message).toContain('maxLength 必须是有限数字')
    expect(rejects({ type: 'number', minimum: '1' }, 1).message).toContain('minimum 必须是有限数字')
    expect(rejects({ type: 'number', exclusiveMinimum: '1' }, 1).message).toContain('exclusiveMinimum 必须是有限数字')
    expect(rejects({ type: 'number', maximum: '1' }, 1).message).toContain('maximum 必须是有限数字')
    expect(rejects({ enum: 'a' }, 'a').message).toContain('enum 必须是数组')
  })

  it('compares const values deeply', () => {
    accepts({ const: 1 }, 1)
    expect(rejects({ const: 1 }, 2).message).toContain('必须等于 1')
    accepts({ const: [1, 2] }, [1, 2])
    expect(rejects({ const: [1, 2] }, [1, 3]).message).toContain('必须等于')
    expect(rejects({ const: [1, 2] }, [1]).message).toContain('必须等于')
    expect(rejects({ const: [1, 2] }, {}).message).toContain('必须等于')
    accepts({ const: { a: 1 } }, { a: 1 })
    expect(rejects({ const: { a: 1 } }, { a: 2 }).message).toContain('必须等于')
    expect(rejects({ const: { a: 1 } }, { a: 1, b: 2 }).message).toContain('必须等于')
    expect(rejects({ const: { a: 1 } }, [1]).message).toContain('必须等于')
    expect(rejects({ const: 1 }, { a: 1 }).message).toContain('必须等于')
  })

  it('checks enum membership', () => {
    accepts({ enum: ['a', 'b'] }, 'a')
    expect(rejects({ enum: ['a', 'b'] }, 'c').message).toContain('必须是 "a" / "b" 之一')
  })

  it('checks required, properties and additionalProperties', () => {
    accepts({ type: 'object', required: ['a'] }, { a: 1 })
    expect(rejects({ type: 'object', required: ['a'] }, {}).path).toBe('a')
    accepts({ type: 'object', properties: { a: { type: 'string' } } }, {})
    accepts({ type: 'object', properties: { a: { type: 'string' } } }, { a: 'x' })
    expect(rejects({ type: 'object', properties: { a: { type: 'string' } } }, { a: 1 }).path).toBe('a')
    accepts({ type: 'object', additionalProperties: false }, {})
    expect(rejects({ type: 'object', additionalProperties: false }, { a: 1 }).path).toBe('a')
    accepts({ type: 'object', properties: { a: {} }, additionalProperties: false }, { a: 1 })
    expect(rejects({ type: 'object', properties: { a: {} }, additionalProperties: false }, { a: 1, b: 2 }).path).toBe('b')
    accepts({ type: 'object', additionalProperties: { type: 'string' } }, { a: 'x' })
    expect(rejects({ type: 'object', additionalProperties: { type: 'string' } }, { a: 1 }).path).toBe('a')
    accepts({ type: 'object', properties: { a: {} }, additionalProperties: { type: 'string' } }, { a: 1, b: 'x' })
  })

  it('checks array item counts and nested items', () => {
    accepts({ type: 'array', minItems: 1, maxItems: 2 }, [1])
    expect(rejects({ type: 'array', minItems: 1 }, []).message).toContain('至少需要 1 项')
    expect(rejects({ type: 'array', maxItems: 1 }, [1, 2]).message).toContain('最多允许 1 项')
    accepts({ type: 'array', items: { type: 'number' } }, [1, 2])
    expect(rejects({ type: 'array', items: { type: 'number' } }, [1, 'x']).path).toBe('[1]')
    accepts({ type: 'array', items: { type: 'object', required: ['a'] } }, [{ a: 1 }])
    expect(rejects({ type: 'array', items: { type: 'object', required: ['a'] } }, [{ a: 1 }, {}]).path).toBe('[1].a')
    accepts({ minItems: 1 }, [1])
    expect(rejects({ minItems: 2 }, [1]).message).toContain('至少需要 2 项')
  })

  it('matches exactly one oneOf branch', () => {
    const schema: FigureTypePayloadSchema = {
      oneOf: [{ enum: ['none'] }, { type: 'object', required: ['a'] }],
    }
    accepts(schema, 'none')
    accepts(schema, { a: 1 })
    expect(rejects(schema, 'other').message).toContain('不匹配 oneOf 的任何子 schema')
    expect(rejects(schema, {}).message).toContain('不匹配 oneOf 的任何子 schema')
    expect(rejects({ oneOf: [{}, {}] }, 1).message).toContain('同时匹配 oneOf 的多个子 schema')
    expect(rejects({ oneOf: 'x' }, 1).message).toContain('oneOf 必须是数组')
  })

  it('checks string and number bounds', () => {
    accepts({ type: 'string', minLength: 1, maxLength: 2 }, 'ab')
    expect(rejects({ type: 'string', minLength: 2 }, 'a').message).toContain('至少需要 2 个字符')
    expect(rejects({ type: 'string', maxLength: 1 }, 'ab').message).toContain('最多允许 1 个字符')
    accepts({ type: 'number', minimum: 1, maximum: 2, exclusiveMinimum: 0 }, 1)
    expect(rejects({ type: 'number', minimum: 2 }, 1).message).toContain('不得小于 2')
    expect(rejects({ type: 'number', exclusiveMinimum: 1 }, 1).message).toContain('必须大于 1')
    expect(rejects({ type: 'number', maximum: 1 }, 2).message).toContain('不得大于 1')
    accepts({ minimum: 10 }, Number.NaN)
    accepts({ maximum: 0 }, Number.POSITIVE_INFINITY)
  })

  it('prefixes failures with the drawing type while keeping the path', () => {
    try {
      assertPayloadMatchesSchema({ type: 'object', required: ['a'] }, {}, 'software.flow')
    } catch (error) {
      expect(error).toBeInstanceOf(PdirPayloadSchemaError)
      expect((error as PdirPayloadSchemaError).message).toContain('software.flow payload 不符合 schema：a:')
      expect((error as PdirPayloadSchemaError).path).toBe('a')
    }
  })

  it('rethrows foreign errors from a corrupt schema', () => {
    const schema = new Proxy<Record<string, JsonValue>>({ type: 'object' }, {
      get(target, key, receiver) {
        if (key === 'const') throw new Error('schema getter failed')
        return Reflect.get(target, key, receiver) as JsonValue
      },
    })
    expect(() => {
      assertPayloadMatchesSchema(schema, {}, 'test')
    }).toThrow('schema getter failed')

    const oneOf = new Proxy<Record<string, JsonValue>>({}, {
      get(target, key, receiver) {
        if (key === 'type') throw new Error('oneOf getter failed')
        return Reflect.get(target, key, receiver) as JsonValue
      },
    })
    expect(() => {
      assertPayloadMatchesSchema({ oneOf: [oneOf] }, 1, 'test')
    }).toThrow('oneOf getter failed')
  })
})
