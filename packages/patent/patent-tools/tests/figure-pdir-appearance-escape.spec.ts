import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  FigureId,
  PdirDocument,
  PdirFigure,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  APPEARANCE_ESCAPE_PLUGINS,
  APPEARANCE_PAYLOAD_SCHEMA,
  APPEARANCE_PLUGIN,
  DOT_RAW_PAYLOAD_SCHEMA,
  DOT_RAW_PLUGIN,
  ESCAPE_HATCH_PLUGINS,
  INLINE_SVG_DATA_URL_PREFIX,
  PdirCompileError,
  PdirPayloadSchemaError,
  TEMPLATE_GENERIC_PAYLOAD_SCHEMA,
  TEMPLATE_GENERIC_PLUGIN,
  assertPayloadMatchesSchema,
} from '../src/figure/pdir/index.ts'
import type { AppearancePayload } from '../src/figure/pdir/index.ts'
import type { FigureTypeCompileResult, FigureTypePayloadSchema } from '../src/figure/pdir.ts'

/** M1-3：外观设计 payload 与 escape hatch 图型。 */

const FIGURE_ID = 'fig-3' as FigureId

/** 读取 JSON 对象。 */
function recordOf(value: unknown): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected JSON object')
  }
  return value as Record<string, JsonValue>
}

/** 读取 JSON 数组。 */
function arrayOf(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) throw new Error('expected JSON array')
  return value as JsonValue[]
}

/** 读取数字字段。 */
function numberOf(record: Record<string, JsonValue>, key: string): number {
  const value = record[key]
  if (typeof value !== 'number') throw new Error(`expected number field ${key}`)
  return value
}

/** 断言 payload 不符合 schema。 */
function expectSchemaError(schema: FigureTypePayloadSchema, payload: JsonValue, typeId: string): void {
  expect(() => { assertPayloadMatchesSchema(schema, payload, typeId) }).toThrow(PdirPayloadSchemaError)
}

/** 为单图编译结果建立案件文档。 */
function documentOf(result: FigureTypeCompileResult): PdirDocument {
  return {
    version: 1,
    caseId: 'case-3' as CaseId,
    applicationType: 'invention',
    components: result.components,
    relations: result.relations,
    sources: [],
  }
}

/** M1-3 登记的图型插件联合。 */
type AppearanceEscapePlugin = (typeof APPEARANCE_ESCAPE_PLUGINS)[number]

/** 编译并按图型插件投影。 */
function roundTrip(
  plugin: AppearanceEscapePlugin,
  input: JsonValue,
): { result: FigureTypeCompileResult; projected: JsonValue } {
  const result = plugin.compile({ figureId: FIGURE_ID, figureNumber: 1, input })
  const projected = plugin.projectLegacy(result.figure, documentOf(result))
  return { result, projected }
}

/** 读取投影后的 `appearance_views` 对象。 */
function appearanceOf(projected: JsonValue): Record<string, JsonValue> {
  return recordOf(recordOf(projected).appearance_views)
}

const APPEARANCE_INPUT = {
  figure_type: 'appearance_view',
  appearance_views: {
    views: [
      {
        name: '主视图',
        body: ' <rect x="0" y="0" width="10" height="5"/> ',
        width_mm: 10,
        height_mm: 5,
        note: '  省略仰视图，产品底部无设计要点  ',
      },
      {
        name: '俯视图',
        body: '<circle cx="5" cy="5" r="5"/>',
        width_mm: 10,
        height_mm: 10,
      },
    ],
    extras: [
      { name: '立体图', body: '<path d="M0 0 L10 0 L10 8 Z"/>', width_mm: 10, height_mm: 8 },
    ],
    caption_font_mm: 3.2,
    cell_mm: 60,
    caption_gap_mm: 3,
    padding_mm: 8,
    first_angle: true,
  },
}

describe('外观设计 payload', () => {
  it('compiles view order, names, vector sources and notes', () => {
    const { result, projected } = roundTrip(APPEARANCE_PLUGIN, APPEARANCE_INPUT)
    expect(result.figure.typeId).toBe('appearance.view')
    expect(result.figure.views.map(view => view.kind)).toEqual(['primary', 'primary', 'auxiliary'])
    expect(result.figure.views.map(view => view.name)).toEqual(['主视图', '俯视图', '立体图'])
    expect(new Set(result.figure.views.map(view => view.id)).size).toBe(3)

    const first = result.figure.views[0]
    if (first?.sourceContent === undefined) throw new Error('expected source content')
    expect(first.sourceContent.mediaType).toBe('image/svg+xml')
    expect(first.sourceContent.ref.startsWith(INLINE_SVG_DATA_URL_PREFIX)).toBe(true)
    expect(first.sourceContent.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(Buffer.from(first.sourceContent.ref.slice(INLINE_SVG_DATA_URL_PREFIX.length), 'base64').toString('utf8'))
      .toBe(' <rect x="0" y="0" width="10" height="5"/> ')

    expect(result.figure.annotations).toHaveLength(1)
    const annotation = result.figure.annotations[0] as Annotation
    expect(annotation.kind).toBe('text')
    expect(annotation.text).toBe('省略仰视图，产品底部无设计要点')
    expect(annotation.target).toEqual({ kind: 'view', viewId: first.id })

    const payload = result.figure.payload as AppearancePayload
    expect(payload).toEqual({
      version: 1,
      appearance: {
        views: [
          { widthMm: 10, heightMm: 5 },
          { widthMm: 10, heightMm: 10 },
        ],
        extras: [{ widthMm: 10, heightMm: 8 }],
        captionFontMm: 3.2,
      },
    })
    expect(result.issues.map(issue => issue.code)).toEqual(['not-assessed'])

    const appearance = appearanceOf(projected)
    expect(arrayOf(appearance.views)).toEqual([
      {
        name: '主视图',
        body: ' <rect x="0" y="0" width="10" height="5"/> ',
        width_mm: 10,
        height_mm: 5,
        note: '省略仰视图，产品底部无设计要点',
      },
      { name: '俯视图', body: '<circle cx="5" cy="5" r="5"/>', width_mm: 10, height_mm: 10 },
    ])
    expect(arrayOf(appearance.extras)).toEqual([
      { name: '立体图', body: '<path d="M0 0 L10 0 L10 8 Z"/>', width_mm: 10, height_mm: 8 },
    ])
    expect(numberOf(appearance, 'caption_font_mm')).toBe(3.2)
    expect(appearance.first_angle).toBeUndefined()
  })

  it('omits optional extras and caption font when absent', () => {
    const { result, projected } = roundTrip(APPEARANCE_PLUGIN, {
      appearance_views: {
        views: [{ name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 }],
      },
    })
    const appearance = appearanceOf(projected)
    expect(appearance.extras).toBeUndefined()
    expect(appearance.caption_font_mm).toBeUndefined()
    expect(arrayOf(appearance.views)).toEqual([
      { name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 },
    ])
    const payload = result.figure.payload as AppearancePayload
    expect(payload.appearance.extras).toEqual([])
    expect(payload.appearance.captionFontMm).toBeUndefined()
  })

  it('reports third-angle input as unsupported while projecting first angle', () => {
    const { result, projected } = roundTrip(APPEARANCE_PLUGIN, {
      appearance_views: {
        views: [{ name: '主视图', body: '<rect width="4" height="3"/>', width_mm: 4, height_mm: 3 }],
        first_angle: false,
      },
    })
    expect(result.issues.map(issue => issue.code)).toEqual(['not-assessed', 'unsupported'])
    expect(result.issues[1]).toMatchObject({ severity: 'advisory', figureId: FIGURE_ID })
    expect(appearanceOf(projected).first_angle).toBeUndefined()
  })

  it('rejects malformed appearance inputs', () => {
    const cases: readonly [string, JsonValue][] = [
      ['input not object', 'appearance_views'],
      ['missing appearance_views', { figure_type: 'appearance_view' }],
      ['missing views', { appearance_views: {} }],
      ['empty views', { appearance_views: { views: [] } }],
      ['view not object', { appearance_views: { views: ['x'] } }],
      ['unknown view name', { appearance_views: { views: [{ name: '斜视图', body: 'x', width_mm: 1, height_mm: 1 }] } }],
      ['duplicate view name', {
        appearance_views: {
          views: [
            { name: '主视图', body: 'x', width_mm: 1, height_mm: 1 },
            { name: '主视图', body: 'y', width_mm: 1, height_mm: 1 },
          ],
        },
      }],
      ['extra duplicates view name', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          extras: [{ name: '主视图', body: 'y', width_mm: 1, height_mm: 1 }],
        },
      }],
      ['duplicate extra name', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          extras: [
            { name: '立体图', body: 'y', width_mm: 1, height_mm: 1 },
            { name: '立体图', body: 'z', width_mm: 1, height_mm: 1 },
          ],
        },
      }],
      ['empty extra name', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          extras: [{ name: '  ', body: 'y', width_mm: 1, height_mm: 1 }],
        },
      }],
      ['empty body', {
        appearance_views: { views: [{ name: '主视图', body: '  ', width_mm: 1, height_mm: 1 }] },
      }],
      ['non-positive width', {
        appearance_views: { views: [{ name: '主视图', body: 'x', width_mm: 0, height_mm: 1 }] },
      }],
      ['non-positive height', {
        appearance_views: { views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: -1 }] },
      }],
      ['note not string', {
        appearance_views: { views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1, note: 1 }] },
      }],
      ['caption font not positive', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          caption_font_mm: 0,
        },
      }],
      ['cell not positive', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          cell_mm: 0,
        },
      }],
      ['caption gap not positive', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          caption_gap_mm: 0,
        },
      }],
      ['padding not positive', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          padding_mm: 0,
        },
      }],
      ['first angle not boolean', {
        appearance_views: {
          views: [{ name: '主视图', body: 'x', width_mm: 1, height_mm: 1 }],
          first_angle: 'no',
        },
      }],
    ]
    for (const [label, input] of cases) {
      expect(() => roundTrip(APPEARANCE_PLUGIN, input), label).toThrow(PdirCompileError)
    }
  })

  it('rejects inconsistent PDIR instead of echoing the payload', () => {
    const { result } = roundTrip(APPEARANCE_PLUGIN, APPEARANCE_INPUT)
    const document = documentOf(result)
    const payload = result.figure.payload as AppearancePayload
    const first = result.figure.views[0] as PdirFigure['views'][number]
    if (first.sourceContent === undefined) throw new Error('expected source content')

    const badCaption = {
      ...result.figure,
      payload: {
        ...payload,
        appearance: { ...payload.appearance, captionFontMm: 0 },
      },
    }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(badCaption, document)).toThrow(PdirPayloadSchemaError)

    const badCount = {
      ...result.figure,
      payload: {
        ...payload,
        appearance: { ...payload.appearance, views: payload.appearance.views.slice(0, 1) },
      },
    }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(badCount, document)).toThrow(PdirCompileError)

    const { name: _name, ...withoutName } = first
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, views: [withoutName, ...result.figure.views.slice(1)] },
      document,
    )).toThrow(PdirCompileError)

    const { sourceContent: _source, ...withoutSource } = first
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, views: [withoutSource, ...result.figure.views.slice(1)] },
      document,
    )).toThrow(PdirCompileError)

    const wrongMedia = { ...first, sourceContent: { ...first.sourceContent, mediaType: 'text/plain' as const } }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, views: [wrongMedia, ...result.figure.views.slice(1)] },
      document,
    )).toThrow(PdirCompileError)

    const externalRef = { ...first, sourceContent: { ...first.sourceContent, ref: 'file.svg' } }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, views: [externalRef, ...result.figure.views.slice(1)] },
      document,
    )).toThrow(PdirCompileError)

    const badDigest = { ...first, sourceContent: { ...first.sourceContent, sha256: '0'.repeat(64) } }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, views: [badDigest, ...result.figure.views.slice(1)] },
      document,
    )).toThrow(PdirCompileError)

    const duplicateNote: Annotation = {
      id: 'ann:dup' as AnnotationId,
      groupId: 'ann:dup' as AnnotationGroupId,
      kind: 'text',
      target: { kind: 'view', viewId: first.id },
      text: '重复',
      evidence: [],
    }
    expect(() => APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, annotations: [...result.figure.annotations, duplicateNote] },
      document,
    )).toThrow(PdirCompileError)

    const ignored: Annotation[] = [
      {
        id: 'ann:numeral' as AnnotationId,
        groupId: 'ann:numeral' as AnnotationGroupId,
        kind: 'numeral',
        target: { kind: 'figure', figureId: FIGURE_ID },
        text: '1',
        evidence: [],
      },
      {
        id: 'ann:figure-text' as AnnotationId,
        groupId: 'ann:figure-text' as AnnotationGroupId,
        kind: 'text',
        target: { kind: 'figure', figureId: FIGURE_ID },
        text: '图注',
        evidence: [],
      },
      {
        id: 'ann:empty-text' as AnnotationId,
        groupId: 'ann:empty-text' as AnnotationGroupId,
        kind: 'text',
        target: { kind: 'view', viewId: first.id },
        evidence: [],
      },
    ]
    const projected = APPEARANCE_PLUGIN.projectLegacy(
      { ...result.figure, annotations: [...result.figure.annotations, ...ignored] },
      document,
    )
    expect(arrayOf(appearanceOf(projected).views)[1]).toEqual({
      name: '俯视图',
      body: '<circle cx="5" cy="5" r="5"/>',
      width_mm: 10,
      height_mm: 10,
    })
  })

  it('keeps the payload schema aligned with the coverage matrix', () => {
    const matrix = readFileSync(new URL('../src/figure/contracts/coverage-matrix.md', import.meta.url), 'utf8')
    const section: string[] = []
    let current: string | undefined
    for (const line of matrix.split('\n')) {
      const heading = /^## (.+)$/.exec(line)
      if (heading !== null) {
        current = heading[1]
        continue
      }
      if (current !== 'appearance_view') continue
      const row = /^\| `([^`]+)` \| (.*?) \|/.exec(line)
      const target = row?.[2]?.trim().replace(/^`|`$/g, '')
      if (target?.startsWith('PDIR-S payload.')) section.push(target.slice('PDIR-S payload.'.length))
    }
    const schemaPaths = (schema: JsonValue, prefix: string): string[] => {
      if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return []
      const properties = schema.properties
      if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return []
      return Object.entries(properties).flatMap(([key, child]) => {
        const path = prefix === '' ? key : `${prefix}.${key}`
        if (typeof child !== 'object' || child === null || Array.isArray(child)) return [path]
        if (child.type === 'object') return schemaPaths(child, path)
        if (child.type === 'array' && typeof child.items === 'object' && child.items !== null && !Array.isArray(child.items)
          && typeof child.items.properties === 'object' && child.items.properties !== null) {
          return schemaPaths(child.items, `${path}[]`)
        }
        return [path]
      })
    }
    const leafFields = (fields: readonly string[]): string[] =>
      fields.filter(field => !fields.some(other => other !== field
        && (other.startsWith(`${field}.`) || other.startsWith(`${field}[]`))))
    const matrixFields = [...new Set(leafFields(section))].sort()
    const schemaFields = leafFields(schemaPaths(APPEARANCE_PAYLOAD_SCHEMA, ''))
      .filter(path => path !== 'version')
      .sort()
    expect(schemaFields).toEqual(matrixFields)
    expect(schemaFields).toEqual([
      'appearance.captionFontMm',
      'appearance.extras[].heightMm',
      'appearance.extras[].widthMm',
      'appearance.views[].heightMm',
      'appearance.views[].widthMm',
    ])
    expectSchemaError(APPEARANCE_PAYLOAD_SCHEMA, {
      version: 1,
      appearance: {
        views: [{ widthMm: 1, heightMm: 1 }],
        extras: [],
        body: '不得在 payload 复制矢量片段',
      },
    }, 'appearance.view')
  })
})

describe('escape hatch 图型', () => {
  it('compiles and projects raw DOT with an escape hatch marker', () => {
    expect(DOT_RAW_PLUGIN.escapeHatch).toBe(true)
    const { result, projected } = roundTrip(DOT_RAW_PLUGIN, {
      figure_type: 'raw_dot',
      view_name: ' 原始附图 ',
      dot: 'digraph { a -> b }',
    })
    expect(result.figure.typeId).toBe('dot.raw')
    expect(result.figure.views[0]?.name).toBe('原始附图')
    expect(result.figure.components).toEqual([])
    expect(result.figure.relations).toEqual([])
    expect(result.figure.payload).toEqual({ version: 1, dot: 'digraph { a -> b }' })
    expect(projected).toEqual({ figure_type: 'raw_dot', dot: 'digraph { a -> b }' })
    expect(ESCAPE_HATCH_PLUGINS.every(plugin => plugin.escapeHatch === true)).toBe(true)
    expect(APPEARANCE_PLUGIN.escapeHatch).toBeUndefined()
  })

  it('rejects empty, missing or externally referencing raw DOT', () => {
    expect(() => roundTrip(DOT_RAW_PLUGIN, { figure_type: 'raw_dot', dot: '  ' })).toThrow(PdirCompileError)
    expect(() => roundTrip(DOT_RAW_PLUGIN, { figure_type: 'raw_dot' })).toThrow(PdirCompileError)
    expect(() => roundTrip(DOT_RAW_PLUGIN, null)).toThrow(PdirCompileError)
    expect(() => roundTrip(DOT_RAW_PLUGIN, {
      dot: 'digraph { a [image="host.png"] }',
    })).toThrow(PdirCompileError)
  })

  it('rejects a raw DOT payload that violates its schema', () => {
    const { result } = roundTrip(DOT_RAW_PLUGIN, { dot: 'digraph {}' })
    const bad = { ...result.figure, payload: { version: 1 as const, dot: '' } }
    expect(() => DOT_RAW_PLUGIN.projectLegacy(bad, documentOf(result))).toThrow(PdirPayloadSchemaError)
  })

  it('compiles and projects an escape hatch template', () => {
    expect(TEMPLATE_GENERIC_PLUGIN.escapeHatch).toBe(true)
    const { result, projected } = roundTrip(TEMPLATE_GENERIC_PLUGIN, {
      figure_type: 'template',
      template: 'simple_flowchart',
    })
    expect(result.figure.typeId).toBe('template.generic')
    expect(result.figure.views[0]?.name).toBe('内置模板')
    expect(result.figure.payload).toEqual({ version: 1, template: 'simple_flowchart' })
    expect(projected).toEqual({ figure_type: 'template', template: 'simple_flowchart' })
  })

  it('rejects an unknown template name', () => {
    expect(() => roundTrip(TEMPLATE_GENERIC_PLUGIN, { template: 'unknown' })).toThrow(PdirCompileError)
    expect(() => roundTrip(TEMPLATE_GENERIC_PLUGIN, {})).toThrow(PdirCompileError)
  })

  it('validates the optional template source reference', () => {
    assertPayloadMatchesSchema(TEMPLATE_GENERIC_PAYLOAD_SCHEMA, {
      version: 1,
      template: 'system_block',
      sourceContent: { ref: 'store/template.dot', sha256: '0'.repeat(64), mediaType: 'text/plain' },
    }, 'template.generic')
    expectSchemaError(TEMPLATE_GENERIC_PAYLOAD_SCHEMA, {
      version: 1,
      template: 'system_block',
      sourceContent: { ref: 'store/template.dot', sha256: '0'.repeat(64), mediaType: 'image/png' },
    }, 'template.generic')
    expectSchemaError(TEMPLATE_GENERIC_PAYLOAD_SCHEMA, {
      version: 1,
      template: 'system_block',
      sourceContent: { ref: 'store/template.dot', sha256: 'short', mediaType: 'text/plain' },
    }, 'template.generic')
    expectSchemaError(TEMPLATE_GENERIC_PAYLOAD_SCHEMA, {
      version: 1,
      template: 'system_block',
      extra: true,
    }, 'template.generic')
    expectSchemaError(DOT_RAW_PAYLOAD_SCHEMA, {
      version: 1,
      dot: 'digraph {}',
      extra: true,
    }, 'dot.raw')
  })
})
