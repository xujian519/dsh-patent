import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CaseId, FigureId, PdirSemantic } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { StructurePayload } from '../src/figure/pdir/payload-electrical-mechanical.ts'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import {
  solveFreeCadProjection,
  type FreeCadProjectionSolveInput,
} from '../src/figure/freecad-pdir.ts'
import type {
  StructureRenderOutcome,
  StructureRenderPort,
  StructureRenderSpec,
} from '../src/figure/freecad-renderer.ts'
import {
  buildPdirFigureArtifact,
  pdirSolverReadiness,
  preparePdirFigure,
  specificationSourceRef,
} from '../src/figure/pdir/artifact-build.ts'
import { caseSourceDigest } from '../src/figure/pdir/expectation.ts'
import { reportFigureCapabilities } from '../src/figure/capability-preflight.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'

const CASE_ID = 'case-fp' as CaseId
const FIGURE_ID = 'fig-1' as FigureId
const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-freecad-pdir-unit-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function structurePdir(input: Record<string, JsonValue | undefined> = {}): PdirSemantic {
  const merged: Record<string, JsonValue | undefined> = {
    figure_type: 'mechanical.structure',
    model_path: '/m/a.step',
    views: ['front'],
    callouts: [{ numeral: '1', label: '壳体', point3d: [0, 0, 1], model: 0 }],
  }
  for (const [key, value] of Object.entries(input)) merged[key] = value
  const clean = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as Record<string, JsonValue>
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: FIGURE_ID,
      figureNumber: 1,
      typeId: 'mechanical.structure',
      input: clean,
    }],
  })
}

function assemblyPdir(input: Record<string, JsonValue> = {}): PdirSemantic {
  return compilePdir({
    caseId: CASE_ID,
    applicationType: 'invention',
    figures: [{
      figureId: FIGURE_ID,
      figureNumber: 1,
      typeId: 'mechanical.assembly',
      input: {
        figure_type: 'mechanical.assembly',
        model_paths: ['/m/a.step', '/m/b.step'],
        views: ['front'],
        callouts: [
          { numeral: '1', label: '壳体', point3d: [0, 0, 1], model: 0 },
          { numeral: '2', label: '弹簧', point3d: [1, 1, 1], model: 1 },
        ],
        ...input,
      },
    }],
  })
}

function baseManifest(): Record<string, unknown> {
  return {
    figureNumber: 1,
    modelPaths: ['/m/a.step'],
    generator: 'freecad-structure',
    views: [{
      name: 'front',
      kind: 'view',
      bbox: [0, 0, 50, 40],
      anchors: [
        { numeral: '1', label: '壳体', callout: 0, model: 0, point2d: [10, 10], visibility: 'visible' },
        { numeral: '2', model: null, point2d: [5, 5] },
      ],
      warnings: ['示例警告'],
      pathOwners: [0, null, null, null],
    }],
  }
}

const BASE_SVG = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE svg>',
  '<svg xmlns="http://www.w3.org/2000/svg">',
  '<title>view</title><desc>desc</desc>',
  '<g fill="none" stroke-width="0.7" transform="translate(1 2)">',
  '<g transform="translate(2)">',
  "<path d='M 0 0 L 10 0' stroke-width=\"0.7\"/>",
  '</g>',
  '<path d="M 0 0 L 0 5" stroke-width="0.1"/>',
  '<path d="M 0 0 L 1 1"/>',
  '<path d="M 0 0 L 2 2" data-dsh-callout="0" data-dsh-detail="0"/>',
  '<line x1="0" y1="0" x2="5" y2="5" data-dsh-role="leader" data-dsh-callout="0" stroke-width="0.2"/>',
  '<line x1="0" y1="0" x2="1" y2="1" data-dsh-role="leader" data-dsh-detail="0"/>',
  '<polygon points="0,0 2,0 2,2" data-dsh-role="terminal" data-dsh-callout="0"/>',
  '<text x="4" y="4" text-anchor="end" data-dsh-role="numeral" data-dsh-callout="0">&lt;1&gt;</text>',
  '<text x="5" y="5" text-anchor="middle" data-dsh-role="numeral">2</text>',
  '<circle cx="5" cy="5" r="2" data-dsh-role="detail-marker" data-dsh-detail="0"/>',
  '<text x="6" y="6" data-dsh-role="detail-label" data-dsh-detail="0">&amp;</text>',
  '<text x="7" y="7">plain</text>',
  '<polyline points="1,1 3,3" stroke-width="0.7" data-dsh-detail="0"/>',
  '<line x1="0" y1="0" x2="1" y2="1" stroke-width="0.7"/>',
  '<circle cx="1" cy="1" r="1" stroke-width="0.7"/>',
  '<g/>',
  '< >',
  '</g>',
  '</svg>',
].join('')

function portOf(options: {
  readonly raw?: string
  readonly manifest?: unknown
  readonly files?: Readonly<Record<string, string>>
  readonly outcome?: StructureRenderOutcome
  readonly throwValue?: unknown
  readonly abortOnRender?: AbortController
  readonly onRender?: (spec: StructureRenderSpec) => void
  readonly manifestPath?: (dir: string) => string
}): StructureRenderPort {
  return async (spec) => {
    options.onRender?.(spec)
    if (options.abortOnRender !== undefined) options.abortOnRender.abort()
    if (options.outcome !== undefined) return options.outcome
    if ('throwValue' in options) throw options.throwValue
    mkdirSync(spec.outputDir, { recursive: true })
    const manifestPath = options.manifestPath?.(spec.outputDir) ?? join(spec.outputDir, 'manifest.json')
    if (options.manifestPath === undefined) {
      writeFileSync(manifestPath, options.raw ?? JSON.stringify(options.manifest), 'utf8')
    }
    for (const [name, text] of Object.entries(options.files ?? { 'fig1_front.svg': BASE_SVG })) {
      writeFileSync(join(spec.outputDir, name), text, 'utf8')
    }
    return { ok: true, manifestPath }
  }
}

function solveInput(
  pdir: PdirSemantic,
  port: StructureRenderPort,
  overrides: Partial<FreeCadProjectionSolveInput> = {},
): FreeCadProjectionSolveInput {
  const figure = pdir.figures[0]!
  return {
    pdir,
    figure,
    resolvedModelPaths: pdir.document.components.length > 0 && figure.typeId === 'mechanical.assembly'
      ? ['/m/a.step', '/m/b.step']
      : ['/m/a.step'],
    outputDir: tempDir(),
    style: resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId }),
    render: port,
    ...overrides,
  }
}

async function solveManifest(raw: string | Record<string, unknown>, files?: Record<string, string>) {
  return solveFreeCadProjection(solveInput(
    structurePdir({ hidden_line_style: 'dashed' }),
    portOf({
      raw: typeof raw === 'string' ? raw : JSON.stringify(raw),
      ...(files === undefined ? {} : { files }),
    }),
  ))
}

describe('FreeCAD PDIR solve units', () => {
  it('maps every SVG primitive, component ownership, hidden line, anchor and centerline', async () => {
    const pdir = structurePdir({
      show_hidden: true,
      hidden_line_style: 'dashed',
      centerlines: [{ view: 'front', from: [1, 1], to: [5, 5] }],
    })
    const manifest = baseManifest()
    const view = (manifest['views'] as Record<string, unknown>[])[0]!
    view['base'] = 'front'
    view['reference'] = 'I'
    view['scale'] = 2
    view['radiusMm'] = 3
    const result = await solveFreeCadProjection(solveInput(pdir, portOf({ manifest })))
    const roles = new Set(result.geometry.elements.map(element => element.role))
    expect(roles).toEqual(new Set([
      'outline', 'edge', 'leader', 'symbol', 'numeral', 'decoration', 'view-name', 'caption', 'centerline',
    ]))
    const hidden = result.geometry.elements.filter(element => element.role === 'edge')
    expect(hidden.length).toBeGreaterThan(0)
    expect(hidden.every(element => element.lineStyle === 'dashed')).toBe(true)
    const centerline = result.geometry.elements.find(element => element.role === 'centerline')
    expect(centerline).toMatchObject({ lineStyle: 'dash-dot', owner: { kind: 'view' } })
    expect(result.warnings).toContain('图1 front：示例警告')
    expect(result.geometry.anchors).toHaveLength(2)
    expect(result.geometry.anchors[0]).toMatchObject({ visibility: 'visible', source: 'explicit' })
    expect(result.geometry.anchors[1]).toMatchObject({ visibility: 'not_assessed', source: 'auto' })
    // 文本实体解码与 text-anchor 透传。
    const numerals = result.geometry.elements.filter(element => element.role === 'numeral')
    expect(numerals).toEqual(expect.arrayContaining([
      expect.objectContaining({ textAnchor: 'end' }),
      expect.objectContaining({ textAnchor: 'middle' }),
    ]))
    const rotatedNumeral = numerals.find(element => element.textAnchor === 'end')
    expect(rotatedNumeral?.shape).toMatchObject({ kind: 'text', text: '<1>' })
    const detailLabel = result.geometry.elements.find(element => element.role === 'view-name')
    expect(detailLabel).toMatchObject({ textAnchor: 'start', shape: { kind: 'text', text: '&' } })
  })

  it('emits automatic centerline geometry from manifest cylinders when the payload enables it', async () => {
    const cylinder = {
      featureId: 'm0-c1',
      model: 0,
      role: 'through_hole',
      axis: [0, 0, 1],
      center3d: [0, 0, 4],
      diameter: 10,
      axialLength: 8,
      axialRange: [-4, 4],
      center2d: [25, 20],
      axis2d: null,
      centerlines: [
        { from: [16, 20], to: [34, 20] },
        { from: [25, 11], to: [25, 29] },
      ],
      retryCenterlines: [
        { from: [18, 20], to: [32, 20] },
        { from: [25, 13], to: [25, 27] },
      ],
      visibleInView: true,
    }
    const manifest = {
      figureNumber: 1,
      modelPaths: ['/m/a.step'],
      views: [{
        name: 'front',
        kind: 'view',
        bbox: [0, 0, 50, 40],
        anchors: [],
        cylinders: [cylinder],
      }],
    }
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 40" width="50mm" height="40mm">',
      '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M 5 5 L 45 5"/></g>',
      '</svg>',
    ].join('')
    let captured: StructureRenderSpec | undefined
    const enabledPdir = structurePdir({ views: ['front'], callouts: [], auto_centerlines: true })
    const enabled = await solveFreeCadProjection(solveInput(
      enabledPdir,
      portOf({ manifest, files: { 'fig1_front.svg': svg }, onRender: (spec) => { captured = spec } }),
    ))
    expect(captured?.autoCenterlines).toBe(true)
    expect(captured?.detectCylinders).toBe(true)
    const autoCenterlines = enabled.geometry.elements.filter(element => element.role === 'centerline')
    expect(autoCenterlines).toHaveLength(2)
    expect(autoCenterlines.every(element => element.lineStyle === 'dash-dot')).toBe(true)

    let legacyCaptured: StructureRenderSpec | undefined
    const legacyPdir = structurePdir({ views: ['front'], callouts: [] })
    const legacy = await solveFreeCadProjection(solveInput(
      legacyPdir,
      portOf({ manifest, files: { 'fig1_front.svg': svg }, onRender: (spec) => { legacyCaptured = spec } }),
    ))
    expect(legacyCaptured?.autoCenterlines).toBe(false)
    expect(legacy.geometry.elements.some(element => element.role === 'centerline')).toBe(false)
  })

  const VALID_CYLINDER = {
    featureId: 'm0-c1',
    model: 0,
    role: 'through_hole',
    axis: [0, 0, 1],
    center3d: [0, 0, 4],
    diameter: 10,
    axialLength: 8,
    axialRange: [-4, 4],
    center2d: [16, 20],
    axis2d: null,
    centerlines: [{ from: [7, 20], to: [25, 20] }],
    retryCenterlines: [{ from: [9, 20], to: [23, 20] }],
    visibleInView: true,
  }

  const CYLINDER_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 40" width="50mm" height="40mm">',
    '<g fill="none" stroke="#000000" stroke-width="0.7"><path d="M 5 5 L 45 5"/></g>',
    '</svg>',
  ].join('')

  function manifestWithCylinders(cylinders: unknown): Record<string, unknown> {
    return {
      figureNumber: 1,
      modelPaths: ['/m/a.step'],
      views: [{
        name: 'front',
        kind: 'view',
        bbox: [0, 0, 50, 40],
        anchors: [],
        cylinders,
      }],
    }
  }

  it('accepts blind_hole/shaft roles and omitted visibleInView in manifest cylinders', async () => {
    const pdir = structurePdir({ views: ['front'], callouts: [], auto_centerlines: true })
    const blind = { ...VALID_CYLINDER, featureId: 'm0-c1', role: 'blind_hole' }
    const shaft = { ...VALID_CYLINDER, featureId: 'm0-c2', role: 'shaft', center2d: [34, 20] }
    const withoutVisible = Object.fromEntries(Object.entries(shaft).filter(([key]) => key !== 'visibleInView'))
    const result = await solveFreeCadProjection(solveInput(
      pdir,
      portOf({
        manifest: manifestWithCylinders([blind, withoutVisible]),
        files: { 'fig1_front.svg': CYLINDER_SVG },
      }),
    ))
    expect(result.geometry.elements.filter(element => element.role === 'centerline')).toHaveLength(2)
  })

  it.each([
    ['cylinders 非数组', {}, 'cylinders 必须是数组'],
    ['条目非对象', [null], '必须是对象'],
    ['featureId 非字符串', [{ ...VALID_CYLINDER, featureId: 1 }], '缺少 featureId'],
    ['featureId 为空', [{ ...VALID_CYLINDER, featureId: '' }], '缺少 featureId'],
    ['role 非法', [{ ...VALID_CYLINDER, role: 'cone' }], 'role 非法'],
    ['diameter 非数', [{ ...VALID_CYLINDER, diameter: 'x' }], 'diameter 非法'],
    ['diameter 非正', [{ ...VALID_CYLINDER, diameter: 0 }], 'diameter 非法'],
    ['center2d 非法', [{ ...VALID_CYLINDER, center2d: [1] }], 'center2d 必须是 null 或两个有限数'],
    ['axis2d 非法', [{ ...VALID_CYLINDER, axis2d: 'x' }], 'axis2d 必须是 null 或两个有限数'],
    ['centerlines 非数组', [{ ...VALID_CYLINDER, centerlines: 'x' }], 'centerlines 必须是数组'],
    ['retryCenterlines 非数组', [{ ...VALID_CYLINDER, retryCenterlines: 'x' }], 'retryCenterlines 必须是数组'],
    ['centerline 条目非对象', [{ ...VALID_CYLINDER, centerlines: [null] }], 'centerlines[0] 必须是对象'],
    ['centerline from 非法', [{ ...VALID_CYLINDER, centerlines: [{ from: [1], to: [2, 2] }] }], 'from/to 必须是两个有限数'],
    ['centerline to 非法', [{ ...VALID_CYLINDER, centerlines: [{ from: [1, 1], to: [2] }] }], 'from/to 必须是两个有限数'],
    ['visibleInView 非法', [{ ...VALID_CYLINDER, visibleInView: 'yes' }], 'visibleInView 必须是布尔值'],
  ])('manifest cylinders 校验失败：%s', async (_label, cylinders, needle) => {
    const pdir = structurePdir({ views: ['front'], callouts: [] })
    await expect(solveFreeCadProjection(solveInput(
      pdir,
      portOf({
        manifest: manifestWithCylinders(cylinders),
        files: { 'fig1_front.svg': CYLINDER_SVG },
      }),
    ))).rejects.toThrow(needle)
  })

  it('handles 3-view grid layout, default views, omitted path owners and unclosed text nodes', async () => {
    const threeViews = structurePdir({ views: ['front', 'top', 'right'] })
    const views = ['front', 'top', 'right'].map(name => ({
      name,
      kind: 'view',
      bbox: [0, 0, 20 + name.length, 15],
      anchors: [],
      warnings: [],
    }))
    const outcome = await solveFreeCadProjection(solveInput(
      threeViews,
      portOf({
        manifest: { figureNumber: 1, modelPaths: ['/m/a.step'], views },
        files: {
          'fig1_front.svg': '<svg><text x="1" y="1">abc',
          'fig1_top.svg': '<svg><path d="M 0 0 L 1 1"/></svg>',
          'fig1_right.svg': '<svg></svg>',
        },
      }),
    ))
    expect(outcome.geometry.widthMm).toBeGreaterThan(20)
    expect(outcome.geometry.elements.some(element => element.role === 'caption')).toBe(true)

    const defaults = structurePdir({
      views: [],
      callouts: [],
    })
    const defaultViews = ['iso', 'front', 'top', 'right'].map(name => ({
      name,
      kind: 'view',
      bbox: [0, 0, 10, 10],
      anchors: [],
    }))
    const defaultOutcome = await solveFreeCadProjection(solveInput(
      defaults,
      portOf({
        manifest: { figureNumber: 1, modelPaths: ['/m/a.step'], views: defaultViews },
        files: {
          'fig1_iso.svg': '<svg/>',
          'fig1_front.svg': '<svg><path d="M 0 0 L 1 1"/></svg>',
          'fig1_top.svg': '<svg/>',
          'fig1_right.svg': '<svg/>',
        },
      }),
    ))
    expect(defaultOutcome.geometry.elements.length).toBeGreaterThan(0)

    const singleWithMeta = structurePdir()
    const manifestWithMeta = baseManifest()
    const view = (manifestWithMeta['views'] as Record<string, unknown>[])[0]!
    view['base'] = 123
    view['reference'] = {}
    view['scale'] = 'bad'
    view['radiusMm'] = null
    const metaOutcome = await solveFreeCadProjection(solveInput(
      singleWithMeta,
      portOf({ manifest: manifestWithMeta }),
    ))
    expect(metaOutcome.geometry.elements.length).toBeGreaterThan(0)
  })

  it('handles plural model fallbacks and ambiguous shared-model component ownership', async () => {
    const multi = structurePdir({
      model_path: undefined,
      model_paths: ['/m/a.step', '/m/b.step'],
      callouts: [{ numeral: '1', label: '壳体' }],
    })
    const manifest = baseManifest()
    manifest['modelPaths'] = ['/m/a.step', '/m/b.step']
    const view = (manifest['views'] as Record<string, unknown>[])[0]!
    view['anchors'] = []
    view['pathOwners'] = [0, null, null, null]
    const multiOutcome = await solveFreeCadProjection(solveInput(multi, portOf({ manifest }), {
      resolvedModelPaths: ['/m/a.step', '/m/b.step'],
    }))
    expect(multiOutcome.geometry.elements.some(element => element.owner.kind === 'view')).toBe(true)

    const ambiguous = structurePdir({
      callouts: [
        { numeral: '1', label: '壳体' },
        { numeral: '2', label: '弹簧' },
      ],
    })
    const singleManifest = baseManifest()
    const singleView = (singleManifest['views'] as Record<string, unknown>[])[0]!
    singleView['anchors'] = []
    const ambiguityOutcome = await solveFreeCadProjection(solveInput(
      ambiguous,
      portOf({ manifest: singleManifest }),
    ))
    expect(ambiguityOutcome.geometry.elements.some(element => element.owner.kind === 'view')).toBe(true)

    const duplicateCallout = structurePdir()
    const duplicateStructure = duplicateCallout.figures[0]!.payload as StructurePayload
    const callout = duplicateStructure.structure.callouts[0]!
    const repeated: PdirSemantic = {
      ...duplicateCallout,
      figures: [{
        ...duplicateCallout.figures[0]!,
        payload: {
          version: 1,
          structure: {
            ...duplicateStructure.structure,
            callouts: [callout, callout],
          },
        } as never,
      }],
    }
    const repeatedManifest = baseManifest()
    ;((repeatedManifest['views'] as Record<string, unknown>[])[0] as Record<string, unknown>)['anchors'] = []
    await expect(solveFreeCadProjection(solveInput(
      repeated,
      portOf({ manifest: repeatedManifest }),
    ))).resolves.toBeDefined()
  })

  it('rejects malformed manifests at the file boundary with actionable errors', async () => {
    const mutate = (
      fn: (manifest: Record<string, unknown>, view: Record<string, unknown>, anchor: Record<string, unknown>) => void,
    ): Record<string, unknown> => {
      const manifest = baseManifest()
      const view = (manifest['views'] as Record<string, unknown>[])[0]!
      const anchor = (view['anchors'] as Record<string, unknown>[])[0]!
      fn(manifest, view, anchor)
      return manifest
    }
    const cases: [string | Record<string, unknown>, RegExp][] = [
      ['{', /不是合法 JSON/u],
      ['[]', /缺少 views 或 modelPaths/u],
      ['{}', /缺少 views 或 modelPaths/u],
      ['{"views":{},"modelPaths":[],"figureNumber":1}', /缺少 views 或 modelPaths/u],
      ['{"views":[],"modelPaths":"x","figureNumber":1}', /缺少 views 或 modelPaths/u],
      ['{"views":[],"modelPaths":[]}', /缺少 figureNumber/u],
      ['{"views":[],"modelPaths":[],"figureNumber":"1"}', /缺少 figureNumber/u],
      [mutate((m) => { m['modelPaths'] = [1] }), /modelPaths 必须是字符串数组/u],
      [mutate((m) => { m['views'] = [1] }), /必须是对象/u],
      [mutate((_m, v) => { v['name'] = '' }), /缺少视图名/u],
      [mutate((_m, v) => { delete v['name'] }), /缺少视图名/u],
      [mutate((_m, v) => { v['kind'] = 'other' }), /kind 不合法/u],
      [mutate((_m, v) => { v['bbox'] = 'bad' }), /bbox 不合法/u],
      [mutate((_m, v) => { v['bbox'] = [0, 0, 1] }), /bbox 不合法/u],
      [mutate((_m, v) => { v['bbox'] = [0, 0, 'x', 1] }), /bbox 不合法/u],
      [mutate((_m, v) => { v['bbox'] = [0, 0, 0, 1] }), /bbox 不合法/u],
      [mutate((_m, v) => { v['bbox'] = [0, 0, 1, 0] }), /bbox 不合法/u],
      [mutate((_m, v) => { delete v['anchors'] }), /缺少 anchors/u],
      [mutate((_m, v) => { v['anchors'] = [1] }), /必须是对象/u],
      [mutate((_m, _v, a) => { delete a['numeral'] }), /缺少 numeral/u],
      [mutate((_m, _v, a) => { a['numeral'] = '' }), /缺少 numeral/u],
      [mutate((_m, _v, a) => { a['model'] = 'x' }), /model 必须是非负整数或 null/u],
      [mutate((_m, _v, a) => { a['model'] = 1.5 }), /model 必须是非负整数或 null/u],
      [mutate((_m, _v, a) => { a['model'] = -1 }), /model 必须是非负整数或 null/u],
      [mutate((_m, _v, a) => { a['point2d'] = [1] }), /point2d 不合法/u],
      [mutate((_m, _v, a) => { a['point2d'] = ['x', 1] }), /point2d 不合法/u],
      [mutate((_m, _v, a) => { a['point2d'] = [1, 'y'] }), /point2d 不合法/u],
      [mutate((_m, _v, a) => { a['callout'] = 'x' }), /callout 必须是非负整数/u],
      [mutate((_m, _v, a) => { a['callout'] = 1.5 }), /callout 必须是非负整数/u],
      [mutate((_m, _v, a) => { a['callout'] = -1 }), /callout 必须是非负整数/u],
      [mutate((_m, v) => { v['pathOwners'] = 'x' }), /pathOwners 必须是数组/u],
      [mutate((_m, v) => { v['pathOwners'] = [1.5] }), /pathOwners 条目非法/u],
      [mutate((_m, v) => { v['pathOwners'] = ['x'] }), /pathOwners 条目非法/u],
      [mutate((_m, v) => { v['pathOwners'] = [-1] }), /pathOwners 条目非法/u],
      [mutate((_m, v) => { v['warnings'] = 'x' }), /warnings 必须是数组/u],
      [mutate((_m, v) => { v['warnings'] = [1] }), /warnings 必须是字符串数组/u],
      [mutate((m) => { m['modelWarnings'] = 'x' }), /modelWarnings 必须是数组/u],
      [mutate((m) => { m['modelWarnings'] = ['ok', 1] }), /modelWarnings 必须是字符串数组/u],
    ]
    for (const [raw, pattern] of cases) {
      await expect(solveManifest(raw)).rejects.toThrow(pattern)
    }
    // 非关键可选字段类型不符时归一为缺省，不阻断合法视图。
    const ignoredFields = mutate((_m, _v, anchor) => {
      anchor['callout'] = undefined
      anchor['label'] = 3
      anchor['visibility'] = 'unknown'
    })
    await expect(solveManifest(ignoredFields)).resolves.toBeDefined()
  })

  it('merges manifest modelWarnings into solve warnings', async () => {
    const manifest = baseManifest()
    manifest['modelWarnings'] = ['/m/a.step 含 1 个未闭合壳，投影结果可能不完整']
    const result = await solveManifest(manifest)
    expect(result.warnings).toContain('图1 模型：/m/a.step 含 1 个未闭合壳，投影结果可能不完整')
    expect(result.manifest.modelWarnings).toEqual(['/m/a.step 含 1 个未闭合壳，投影结果可能不完整'])
  })

  it('accepts manifests without modelWarnings (older script output)', async () => {
    const result = await solveManifest(baseManifest())
    expect(result.manifest.modelWarnings).toBeUndefined()
    expect(result.warnings.some(warning => warning.startsWith('图1 模型：'))).toBe(false)
  })

  it('rejects malformed SVG content and path owner count mismatches', async () => {
    const svgCases: [string, RegExp][] = [
      ['<svg></g></svg>', /没有匹配的 <g>/u],
      ['<svg><g></svg>', /<g> 未闭合/u],
      ['<svg><path/></svg>', /缺少 d/u],
      ['<svg><polygon/></svg>', /缺少 points/u],
      ['<svg><rect/></svg>', /不支持的标签/u],
      ['<svg><g transform="scale(2)"></g></svg>', /不支持的 transform/u],
      ['<svg><line x1="x" y1="0" x2="1" y2="1"/></svg>', /属性 x1/u],
      ['<svg><line y1="0" x2="1" y2="1"/></svg>', /属性 x1/u],
      ['<svg><polygon points="0,0 1"/></svg>', /points 列表非法/u],
      ['<svg><polygon points="0,0 1,1 2"/></svg>', /points 列表非法/u],
      ['<svg><path d="M 0 0 L 1 1" data-dsh-role="weird"/></svg>', /未知 data-dsh-role/u],
      ['<svg><line x1="0" y1="0" x2="1" y2="1" data-dsh-role="leader" data-dsh-callout="5"/></svg>', /不存在的件号/u],
    ]
    for (const [svg, pattern] of svgCases) {
      const manifest = baseManifest()
      const view = (manifest['views'] as Record<string, unknown>[])[0]!
      view['anchors'] = []
      delete view['pathOwners']
      await expect(solveManifest(manifest, { 'fig1_front.svg': svg })).rejects.toThrow(pattern)
    }
    const mismatch = baseManifest()
    ;((mismatch['views'] as Record<string, unknown>[])[0] as Record<string, unknown>)['pathOwners'] = [0]
    await expect(solveManifest(mismatch)).rejects.toThrow(/pathOwners 数量/u)
    await expect(solveManifest(baseManifest(), {})).rejects.toThrow(/SVG 不可读/u)
  })

  it('rejects inconsistent projection inputs, render failures, manifest mismatches and aborts', async () => {
    const pdir = structurePdir()
    const basePort = portOf({ manifest: baseManifest() })
    await expect(solveFreeCadProjection(solveInput(pdir, basePort, {
      signal: AbortSignal.abort(),
    }))).rejects.toThrow(/已取消/u)

    const nonProjection: PdirSemantic = {
      ...pdir,
      figures: [{ ...pdir.figures[0]!, typeId: 'dot.raw' }],
    }
    await expect(solveFreeCadProjection(solveInput(nonProjection, basePort)))
      .rejects.toThrow(/不是结构\/装配投影/u)

    const badPayload: PdirSemantic = {
      ...pdir,
      figures: [{ ...pdir.figures[0]!, payload: { version: 2, structure: undefined } as never }],
    }
    await expect(solveFreeCadProjection(solveInput(badPayload, basePort)))
      .rejects.toThrow(/结构载荷不合法/u)

    const assembly = assemblyPdir()
    const badAssembly: PdirSemantic = {
      ...assembly,
      figures: [{ ...assembly.figures[0]!, payload: { version: 1 } as never }],
    }
    await expect(solveFreeCadProjection(solveInput(badAssembly, basePort, {
      resolvedModelPaths: ['/m/a.step', '/m/b.step'],
    }))).rejects.toThrow(/装配载荷不合法/u)

    await expect(solveFreeCadProjection(solveInput(pdir, basePort, { resolvedModelPaths: [] })))
      .rejects.toThrow(/模型数量不一致/u)

    const missingComponent: PdirSemantic = {
      ...pdir,
      document: { ...pdir.document, components: [] },
    }
    await expect(solveFreeCadProjection(solveInput(missingComponent, basePort)))
      .rejects.toThrow(/未登记部件/u)

    const missingNumeral: PdirSemantic = {
      ...pdir,
      document: {
        ...pdir.document,
        components: pdir.document.components.map((component) => {
          const { numeral: _numeral, ...rest } = component
          return rest
        }),
      },
    }
    await expect(solveFreeCadProjection(solveInput(missingNumeral, basePort)))
      .rejects.toThrow(/缺少组件标号/u)

    const baseStructure = pdir.figures[0]!.payload as StructurePayload
    const outOfRange: PdirSemantic = {
      ...pdir,
      figures: [{
        ...pdir.figures[0]!,
        payload: {
          version: 1,
          structure: {
            ...baseStructure.structure,
            callouts: [{ ...baseStructure.structure.callouts[0]!, model: 5 }],
          },
        } as never,
      }],
    }
    await expect(solveFreeCadProjection(solveInput(outOfRange, basePort)))
      .rejects.toThrow(/零件下标越界/u)

    const badPoint: PdirSemantic = {
      ...pdir,
      figures: [{
        ...pdir.figures[0]!,
        payload: {
          version: 1,
          structure: {
            ...baseStructure.structure,
            callouts: [{ ...baseStructure.structure.callouts[0]!, point3d: [1, 2] as never }],
          },
        } as never,
      }],
    }
    await expect(solveFreeCadProjection(solveInput(badPoint, basePort)))
      .rejects.toThrow(/3D 锚点/u)

    const viewsPdir = structurePdir({ views: ['front', 'top'] })
    const missingView = {
      ...viewsPdir.figures[0]!,
      views: viewsPdir.figures[0]!.views.filter(view => view.name === 'front'),
    }
    await expect(solveFreeCadProjection(solveInput(viewsPdir, basePort, { figure: missingView })))
      .rejects.toThrow(/缺少投影视图/u)

    const renderError = (error: unknown, abort?: AbortController) =>
      solveFreeCadProjection(solveInput(pdir, portOf({
        throwValue: error,
        ...(abort === undefined ? {} : { abortOnRender: abort }),
      }), abort === undefined ? {} : { signal: abort.signal }))
    await expect(renderError('boom')).rejects.toThrow(/render-failed|投影调用失败/u)
    await expect(renderError(new Error('boom'))).rejects.toThrow(/boom/u)
    const abortOnThrow = new AbortController()
    await expect(renderError(new Error('cancelled'), abortOnThrow)).rejects.toThrow(/已取消/u)

    const outcome = (code: 'not_installed' | 'aborted' | 'render_failed'): StructureRenderOutcome => ({
      ok: false,
      code,
      error: `err:${code}`,
    })
    await expect(solveFreeCadProjection(solveInput(pdir, portOf({ outcome: outcome('not_installed') }))))
      .rejects.toMatchObject({ code: 'renderer-not-installed' })
    await expect(solveFreeCadProjection(solveInput(pdir, portOf({ outcome: outcome('aborted') }))))
      .rejects.toMatchObject({ code: 'aborted' })
    await expect(solveFreeCadProjection(solveInput(pdir, portOf({ outcome: outcome('render_failed') }))))
      .rejects.toMatchObject({ code: 'render-failed' })
    const abortingOutcome = new AbortController()
    await expect(solveFreeCadProjection(solveInput(
      pdir,
      portOf({ outcome: outcome('render_failed'), abortOnRender: abortingOutcome }),
      { signal: abortingOutcome.signal },
    ))).rejects.toMatchObject({ code: 'aborted' })
    const abortAfterRender = new AbortController()
    await expect(solveFreeCadProjection(solveInput(
      pdir,
      portOf({ manifest: baseManifest(), abortOnRender: abortAfterRender }),
      { signal: abortAfterRender.signal },
    ))).rejects.toThrow(/已取消/u)

    await expect(solveFreeCadProjection(solveInput(pdir, portOf({
      manifest: baseManifest(),
      manifestPath: dir => join(dir, 'missing.json'),
    })))).rejects.toThrow(/manifest 不可读/u)

    const wrongNumber = baseManifest()
    wrongNumber['figureNumber'] = 2
    await expect(solveManifest(wrongNumber)).rejects.toThrow(/图号/u)
    const wrongModels = baseManifest()
    wrongModels['modelPaths'] = ['/m/a.step', '/m/b.step']
    await expect(solveManifest(wrongModels)).rejects.toThrow(/模型数量/u)
    const wrongModelPaths = baseManifest()
    wrongModelPaths['modelPaths'] = ['/m/other.step']
    await expect(solveManifest(wrongModelPaths)).rejects.toThrow(/模型路径列表/u)
    const noViews = baseManifest()
    noViews['views'] = []
    await expect(solveManifest(noViews)).rejects.toThrow(/普通视图/u)
    const extraDetail = baseManifest()
    ;(extraDetail['views'] as Record<string, unknown>[]).push({
      name: 'detail1', kind: 'detail', bbox: [0, 0, 10, 10], anchors: [], base: 'front',
    })
    await expect(solveManifest(extraDetail)).rejects.toThrow(/放大视图/u)
    const wrongView = baseManifest()
    ;((wrongView['views'] as Record<string, unknown>[])[0] as Record<string, unknown>)['name'] = 'top'
    await expect(solveManifest(wrongView)).rejects.toThrow(/未请求的视图/u)

    const duplicateViewsPdir: PdirSemantic = {
      ...pdir,
      figures: [{
        ...pdir.figures[0]!,
        payload: {
          version: 1,
          structure: {
            ...(pdir.figures[0]!.payload as { structure: Record<string, unknown> }).structure,
            views: ['front', 'front'],
          },
        } as never,
      }],
    }
    const duplicate = baseManifest()
    ;(duplicate['views'] as Record<string, unknown>[]).push({ ...((duplicate['views'] as Record<string, unknown>[])[0] as Record<string, unknown>) })
    await expect(solveFreeCadProjection(solveInput(
      duplicateViewsPdir,
      portOf({ manifest: duplicate, files: { 'fig1_front.svg': BASE_SVG } }),
    ))).rejects.toThrow(/重复视图/u)

    const detailPdir = structurePdir({
      views: ['front'],
      details: [{ base: 'front', center: [0, 0, 0], radius_mm: 1 }],
      centerlines: [{ view: 'front', from: [1, 1], to: [2, 2] }],
    })
    const detailManifest = baseManifest()
    ;(detailManifest['views'] as Record<string, unknown>[]).push({
      name: 'detail1', kind: 'detail', bbox: [0, 0, 10, 10], anchors: [], base: 'front',
    })
    const detailResult = await solveFreeCadProjection(solveInput(
      detailPdir,
      portOf({
        manifest: detailManifest,
        files: { 'fig1_front.svg': BASE_SVG, 'fig1_detail1.svg': '<svg><path d="M 0 0 L 1 1"/></svg>' },
      }),
    ))
    expect(detailResult.geometry.elements.some(element => element.role === 'centerline')).toBe(true)
    const badDetailBase = baseManifest()
    ;(badDetailBase['views'] as Record<string, unknown>[]).push({
      name: 'detail1', kind: 'detail', bbox: [0, 0, 10, 10], anchors: [], base: 'top',
    })
    await expect(solveFreeCadProjection(solveInput(
      detailPdir,
      portOf({ manifest: badDetailBase, files: { 'fig1_front.svg': BASE_SVG, 'fig1_detail1.svg': '<svg/>' } }),
    ))).rejects.toThrow(/基视图/u)
    const noBaseView: PdirSemantic = {
      ...detailPdir,
      figures: [{
        ...detailPdir.figures[0]!,
        views: detailPdir.figures[0]!.views.map((view) => {
          if (view.kind !== 'detail') return view
          const copy = { ...view }
          Reflect.deleteProperty(copy, 'baseView')
          return copy
        }),
      }],
    }
    await expect(solveFreeCadProjection(solveInput(
      noBaseView,
      portOf({ manifest: detailManifest, files: { 'fig1_front.svg': BASE_SVG, 'fig1_detail1.svg': '<svg/>' } }),
    ))).rejects.toThrow(/基视图/u)
  })

  it('validates anchor callout indices and multi-model null anchors', async () => {
    const badAnchor = baseManifest()
    const anchor = ((badAnchor['views'] as Record<string, unknown>[])[0]!['anchors'] as Record<string, unknown>[])[0]!
    anchor['callout'] = 5
    await expect(solveManifest(badAnchor)).rejects.toThrow(/不存在的件号/u)

    const assembly = assemblyPdir()
    const nullAnchor = baseManifest()
    nullAnchor['modelPaths'] = ['/m/a.step', '/m/b.step']
    const view = (nullAnchor['views'] as Record<string, unknown>[])[0]!
    view['anchors'] = [{ numeral: '1', model: null, point2d: [5, 5] }]
    await expect(solveFreeCadProjection(solveInput(assembly, portOf({ manifest: nullAnchor }))))
      .rejects.toThrow(/归属零件/u)
  })

  it('exposes mechanical readiness, capability preflight and source merge conflicts', () => {
    expect(pdirSolverReadiness('mechanical.structure', false, true)).toEqual({ ready: true })
    expect(pdirSolverReadiness('mechanical.assembly', false)).toMatchObject({ ready: false })
    expect(pdirSolverReadiness('dot.raw', false)).toMatchObject({ ready: false })
    expect(pdirSolverReadiness('dot.raw', false).reason).toContain('没有 PDIR 求解器')

    const full = {
      approvalVerifier: true,
      filingProviders: true,
      signingIssuer: true,
      signingKey: true,
      approvalService: true,
    }
    const available = reportFigureCapabilities({
      typeId: 'mechanical.structure',
      renderLayoutAvailable: false,
      freecadRenderAvailable: true,
      fontFileCount: 1,
      deployment: full,
    })
    expect(available.solvable.available).toBe(true)
    expect(available.formallyBuildable.available).toBe(true)
    expect(available.finalDeliverable.available).toBe(true)

    const text = '## 具体实施方式\n\n壳体1。'
    const sourceRef = specificationSourceRef(text)
    const pdir = structurePdir()
    const input: Record<string, JsonValue> = {
      figure_type: 'mechanical.structure',
      model_path: '/m/a.step',
      views: ['front'],
      callouts: [{ numeral: '1', label: '壳体', model: 0 }],
    }
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      specification: { text, sourceRef },
      modelSources: [{ ref: sourceRef, sha256: 'b'.repeat(64), mediaType: 'text/plain' }],
    })).toThrow(/摘要或媒体类型不一致/u)
    expect(() => preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      specification: { text, sourceRef },
      modelSources: [{ ref: sourceRef, sha256: sha256Hex(text), mediaType: 'application/json' }],
    })).toThrow(/摘要或媒体类型不一致/u)
    const matchingSource = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: input,
      typeId: 'mechanical.structure',
      specification: { text, sourceRef },
      modelSources: [{ ref: sourceRef, sha256: sha256Hex(text), mediaType: 'text/plain' }],
    })
    expect(matchingSource.pdir.document.sources.some(source => source.ref === sourceRef)).toBe(true)

    const described = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: {
        figure_type: 'mechanical.structure',
        model_path: '/m/a.step',
        figure_description: '图说明',
      },
      typeId: 'mechanical.structure',
    })
    expect(described.pdir.figures[0]?.content?.purpose).toBe('图说明')
    const fallback = preparePdirFigure({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: {
        figure_type: 'mechanical.structure',
        model_path: '/m/a.step',
        view_name: '  ',
        figure_description: '  ',
      },
      typeId: 'mechanical.structure',
    })
    expect(fallback.pdir.figures[0]?.content?.purpose).toBe('structure')

    const duplicateSource: PdirSemantic = {
      ...pdir,
      document: {
        ...pdir.document,
        sources: [
          { ref: 'dup', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
          { ref: 'dup', sha256: 'b'.repeat(64), mediaType: 'text/plain' },
        ],
      },
    }
    expect(() => caseSourceDigest(duplicateSource)).toThrow(/摘要或媒体类型不一致/u)
    const sameSource: PdirSemantic = {
      ...pdir,
      document: {
        ...pdir.document,
        sources: [
          { ref: 'dup', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
          { ref: 'dup', sha256: 'a'.repeat(64), mediaType: 'text/plain' },
        ],
      },
    }
    expect(caseSourceDigest(sameSource)).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('maps circle callouts without a stroke width and passes exploded payloads to the renderer', async () => {
    const circleSvg = BASE_SVG
      .replace('<g fill="none" stroke-width="0.7" transform="translate(1 2)">', '<g fill="none" transform="translate(1 2)">')
      .replace('<circle cx="1" cy="1" r="1" stroke-width="0.7"/>', '<circle cx="2" cy="2" r="1" data-dsh-callout="0"/>')
    const circleResult = await solveFreeCadProjection(solveInput(
      structurePdir(),
      portOf({ manifest: baseManifest(), files: { 'fig1_front.svg': circleSvg } }),
    ))
    expect(circleResult.geometry.elements.some(element => element.shape.kind === 'circle')).toBe(true)

    const exploded = structurePdir({
      model_path: undefined,
      model_paths: ['/m/a.step', '/m/b.step'],
      callouts: [{ numeral: '1', label: '壳体' }],
      exploded: true,
    })
    const manifest = baseManifest()
    manifest['modelPaths'] = ['/m/a.step', '/m/b.step']
    const view = (manifest['views'] as Record<string, unknown>[])[0]!
    view['anchors'] = []
    view['pathOwners'] = [0, null, null, null]
    let seenExploded: boolean | undefined
    await solveFreeCadProjection(solveInput(
      exploded,
      portOf({
        manifest,
        files: { 'fig1_front.svg': BASE_SVG },
        onRender: (spec) => { seenExploded = spec.exploded },
      }),
      { resolvedModelPaths: ['/m/a.step', '/m/b.step'] },
    ))
    expect(seenExploded).toBe(true)
  })

  it('builds formal artifacts through the injected FreeCAD port and tool capability gates', async () => {
    const root = tempDir()
    const modelA = join(root, 'a.step')
    const modelB = join(root, 'b.step')
    writeFileSync(modelA, 'step-a')
    writeFileSync(modelB, 'step-b')
    const dynamicPort: StructureRenderPort = async (spec) => {
      mkdirSync(spec.outputDir, { recursive: true })
      const views = spec.views.map(name => ({
        name,
        kind: 'view',
        bbox: [0, 0, 20, 20],
        anchors: [],
        pathOwners: [0],
      }))
      const manifestPath = join(spec.outputDir, 'manifest.json')
      writeFileSync(manifestPath, JSON.stringify({
        figureNumber: spec.figureNumber,
        modelPaths: [...spec.modelPaths],
        generator: 'freecad-structure',
        views,
      }), 'utf8')
      for (const view of views) {
        writeFileSync(join(spec.outputDir, `fig${String(spec.figureNumber)}_${view.name}.svg`),
          '<svg><path d="M 0 0 L 1 1"/></svg>', 'utf8')
      }
      return { ok: true, manifestPath }
    }
    const approvals = {
      verify: async (request: { receiptRef: string }) => ({
        receiptRef: request.receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    }
    const receiptRef = `figure_review@${'c'.repeat(64)}`
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.structure' })
    const specificationText = '## 具体实施方式\n\n壳体1与弹簧2连接。'
    const specification = { text: specificationText, sourceRef: specificationSourceRef(specificationText) }
    const structureInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: modelA,
      views: ['front'],
      callouts: [{ numeral: '1', label: '壳体', model: 0 }],
      line_width_mm: 0.5,
    }
    const builtStructure = await buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: structureInput,
      typeId: 'mechanical.structure',
      caseDir: join(root, 'case-structure'),
      outputDir: join(root, 'out-structure'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef,
      approvals,
      renderStructure: dynamicPort,
      specification,
    })
    expect(builtStructure.artifact.engine.renderer).toBe('freecad-techdraw')

    const assemblyInput: Record<string, JsonValue> = {
      figure_type: 'mechanical.assembly',
      figure_number: 1,
      model_paths: [modelA, modelB],
      views: ['front'],
      callouts: [
        { numeral: '1', label: '壳体', model: 0 },
        { numeral: '2', label: '弹簧', model: 1 },
      ],
      line_width_mm: 0.7,
    }
    const builtAssembly = await buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: assemblyInput,
      typeId: 'mechanical.assembly',
      caseDir: join(root, 'case-assembly'),
      outputDir: join(root, 'out-assembly'),
      filename: 'fig1',
      style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.assembly' }),
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef,
      approvals,
      renderStructure: dynamicPort,
      specification,
    })
    expect(builtAssembly.artifact.engine.renderer).toBe('freecad-techdraw')
    expect(builtAssembly.artifact.styleRef.overrides).toContain('lineWidthsMm.outline')

    const missingPort = await buildPdirFigureArtifact({
      caseId: CASE_ID,
      figureNumber: 1,
      figureInput: structureInput,
      typeId: 'mechanical.structure',
      caseDir: join(root, 'case-missing-port'),
      outputDir: join(root, 'out-missing-port'),
      filename: 'fig1',
      style,
      fontName: 'Helvetica',
      dotEngine: 'dot',
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      receiptRef,
      approvals,
      specification,
    }).catch((error: unknown) => error)
    expect(missingPort).toMatchObject({ code: 'setup_required' })

    const caseDir = join(root, 'tool-case')
    mkdirSync(caseDir, { recursive: true })
    const inputPath = join(root, 'structure.json')
    writeFileSync(inputPath, JSON.stringify(structureInput), 'utf8')
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, specificationText, 'utf8')
    const baseDeps = {
      cwd: root,
      workRoot: root,
      outputDir: join(root, 'tool-out'),
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
    }
    const disabledTool = createBuildPdirFigureArtifactTool({
      ...baseDeps,
      renderStructure: dynamicPort,
    })
    const disabled = await disabledTool.execute({
      action: 'capabilities',
      case_id: 'tool-case',
      figure_input: inputPath,
    }, { signal: new AbortController().signal } as never) as { capabilities: { solvable: { available: boolean } } }
    expect(disabled.capabilities.solvable.available).toBe(false)
    const noPortTool = createBuildPdirFigureArtifactTool({
      ...baseDeps,
      mechanicalStructureEnabled: true,
    })
    const noPort = await noPortTool.execute({
      action: 'capabilities',
      case_id: 'tool-case',
      figure_input: inputPath,
    }, { signal: new AbortController().signal } as never) as { capabilities: { solvable: { available: boolean } } }
    expect(noPort.capabilities.solvable.available).toBe(false)
    const enabledTool = createBuildPdirFigureArtifactTool({
      ...baseDeps,
      renderStructure: dynamicPort,
      mechanicalStructureEnabled: true,
      mechanicalAssemblyEnabled: true,
    })
    const enabled = await enabledTool.execute({
      action: 'capabilities',
      case_id: 'tool-case',
      figure_input: inputPath,
    }, { signal: new AbortController().signal } as never) as { capabilities: { solvable: { available: boolean } } }
    expect(enabled.capabilities.solvable.available).toBe(true)
    const prepared = await enabledTool.execute({
      action: 'prepare',
      case_id: 'tool-case',
      figure_input: inputPath,
      specification: specPath,
    }, { signal: new AbortController().signal } as never) as { ready: boolean; semanticDigest: string }
    expect(prepared.ready).toBe(true)
    const built = await enabledTool.execute({
      action: 'build',
      case_id: 'tool-case',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: receiptRef,
    }, { signal: new AbortController().signal } as never) as { artifactRef?: string }
    expect(built.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/u)

    const assemblyPath = join(root, 'assembly.json')
    writeFileSync(assemblyPath, JSON.stringify(assemblyInput), 'utf8')
    const assemblyCap = await enabledTool.execute({
      action: 'capabilities',
      case_id: 'tool-case',
      figure_input: assemblyPath,
    }, { signal: new AbortController().signal } as never) as { capabilities: { solvable: { available: boolean } } }
    expect(assemblyCap.capabilities.solvable.available).toBe(true)
    const circuitPath = join(root, 'circuit.json')
    writeFileSync(circuitPath, JSON.stringify({
      figure_type: 'circuit',
      circuit: { components: [{ id: 'r', kind: 'resistor', col: 0, row: 0 }], connections: [] },
    }), 'utf8')
    const circuitCap = await enabledTool.execute({
      action: 'capabilities',
      case_id: 'tool-case',
      figure_input: circuitPath,
    }, { signal: new AbortController().signal } as never) as { capabilities: { solvable: { available: boolean } } }
    expect(circuitCap.capabilities.solvable.available).toBe(true)
  })

  it('resolves auto_centerlines from Config into the PDIR payload and passes it to the FreeCAD render spec', async () => {
    const root = tempDir()
    const model = join(root, 'a.step')
    writeFileSync(model, 'step-a')
    const caseDir = join(root, 'auto-case')
    mkdirSync(caseDir, { recursive: true })
    const baseInput = {
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: model,
      views: ['front'],
      callouts: [{ numeral: '1', label: '壳体', model: 0 }],
    }
    const inputPath = join(root, 'structure.json')
    writeFileSync(inputPath, JSON.stringify(baseInput), 'utf8')
    const inputFalsePath = join(root, 'structure-false.json')
    writeFileSync(inputFalsePath, JSON.stringify({ ...baseInput, auto_centerlines: false }), 'utf8')
    const specificationText = '## 具体实施方式\n\n壳体1与弹簧2连接。'
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, specificationText, 'utf8')
    const approvals = {
      verify: async (request: { receiptRef: string }) => ({
        receiptRef: request.receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    }
    const receiptRef = `figure_review@${'d'.repeat(64)}`
    const captured: StructureRenderSpec[] = []
    const port: StructureRenderPort = async (spec) => {
      captured.push(spec)
      mkdirSync(spec.outputDir, { recursive: true })
      const manifestPath = join(spec.outputDir, 'manifest.json')
      const views = spec.views.map(name => ({ name, kind: 'view', bbox: [0, 0, 20, 20], anchors: [], pathOwners: [0] }))
      writeFileSync(manifestPath, JSON.stringify({
        figureNumber: spec.figureNumber,
        modelPaths: [...spec.modelPaths],
        generator: 'freecad-structure',
        views,
      }), 'utf8')
      for (const view of views) {
        writeFileSync(join(spec.outputDir, `fig${String(spec.figureNumber)}_${view.name}.svg`), '<svg><path d="M 0 0 L 1 1"/></svg>', 'utf8')
      }
      return { ok: true, manifestPath }
    }
    const toolWith = (autoCenterlines: boolean) => createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      outputDir: join(root, `out-${String(autoCenterlines)}`),
      config: { structureFigureAutoCenterlines: autoCenterlines },
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: port,
    })
    const exec = { signal: new AbortController().signal } as never
    const preparedDefault = await toolWith(true).execute({
      action: 'prepare', case_id: 'auto-case', figure_input: inputPath, specification: specPath,
    }, exec) as { semanticDigest: string }
    const preparedFalse = await toolWith(false).execute({
      action: 'prepare', case_id: 'auto-case', figure_input: inputPath, specification: specPath,
    }, exec) as { semanticDigest: string }
    const preparedExplicitFalse = await toolWith(true).execute({
      action: 'prepare', case_id: 'auto-case', figure_input: inputFalsePath, specification: specPath,
    }, exec) as { semanticDigest: string }
    expect(preparedDefault.semanticDigest).not.toBe(preparedFalse.semanticDigest)
    expect(preparedFalse.semanticDigest).toBe(preparedExplicitFalse.semanticDigest)

    await toolWith(true).execute({
      action: 'build',
      case_id: 'auto-case',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: receiptRef,
    }, exec)
    expect(captured.at(-1)?.autoCenterlines).toBe(true)
    expect(captured.at(-1)?.detectCylinders).toBe(true)
    await toolWith(false).execute({
      action: 'build',
      case_id: 'auto-case',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: receiptRef,
    }, exec)
    expect(captured.at(-1)?.autoCenterlines).toBe(false)
    expect(captured.at(-1)?.detectCylinders).toBe(true)
  })

  it('accepts structure_edge_policy on the formal build tool and returns projection evidence', async () => {
    const root = tempDir()
    const model = join(root, 'a.step')
    writeFileSync(model, 'step-a')
    const caseDir = join(root, 'edge-policy-case')
    mkdirSync(caseDir, { recursive: true })
    const figureInput = {
      figure_type: 'mechanical.structure',
      figure_number: 1,
      model_path: model,
      views: ['front'],
      callouts: [{ numeral: '1', label: '壳体', model: 0 }],
    }
    const inputPath = join(root, 'structure.json')
    writeFileSync(inputPath, JSON.stringify(figureInput), 'utf8')
    const specificationText = '## 具体实施方式\n\n壳体1与弹簧2连接。'
    const specPath = join(root, 'spec.md')
    writeFileSync(specPath, specificationText, 'utf8')
    const approvals = {
      verify: async (request: { receiptRef: string }) => ({
        receiptRef: request.receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    }
    const receiptRef = `figure_review@${'e'.repeat(64)}`
    const captured: StructureRenderSpec[] = []
    const port: StructureRenderPort = async (spec) => {
      captured.push(spec)
      mkdirSync(spec.outputDir, { recursive: true })
      const manifestPath = join(spec.outputDir, 'manifest.json')
      const views = spec.views.map(name => ({ name, kind: 'view', bbox: [0, 0, 20, 20], anchors: [], pathOwners: [0, 0, 0] }))
      writeFileSync(manifestPath, JSON.stringify({
        figureNumber: spec.figureNumber,
        modelPaths: [...spec.modelPaths],
        generator: 'freecad-structure',
        views,
      }), 'utf8')
      for (const view of views) {
        writeFileSync(join(spec.outputDir, `fig${String(spec.figureNumber)}_${view.name}.svg`), [
          '<svg xmlns="http://www.w3.org/2000/svg">',
          '<g fill="none" stroke-width="0.7">',
          '<path d="M 0 0 L 10 0" data-dsh-edge-kind="outline"/>',
          '<path d="M 0 1 L 10 1" data-dsh-edge-kind="curve"/>',
          '<path d="M 0 2 L 10 2" data-dsh-edge-kind="seam"/>',
          '</g>',
          '</svg>',
        ].join(''), 'utf8')
      }
      return { ok: true, manifestPath }
    }
    const tool = createBuildPdirFigureArtifactTool({
      cwd: root,
      workRoot: root,
      outputDir: join(root, 'out'),
      approvals: () => approvals,
      fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
      mechanicalStructureEnabled: true,
      mechanicalReady: () => true,
      renderStructure: port,
    })
    const args = {
      action: 'build',
      case_id: 'edge-policy-case',
      figure_input: inputPath,
      specification: specPath,
      semantic_receipt_ref: receiptRef,
      structure_edge_policy: { drop_edge_kinds: ['seam'] },
    }
    const result = await tool.execute(args, { signal: new AbortController().signal } as never) as {
      projectionSvgs?: readonly {
        viewName: string
        originalRef: { mediaType: string }
        processedRef: { mediaType: string }
        removed: readonly { kind: string; count: number }[]
      }[]
    }
    expect(captured.at(-1)?.edgePolicy).toEqual({ dropEdgeKinds: ['seam'] })
    expect(result.projectionSvgs).toHaveLength(1)
    expect(result.projectionSvgs?.[0]?.viewName).toBe('front')
    expect(result.projectionSvgs?.[0]?.originalRef.mediaType).toBe('image/svg+xml')
    expect(result.projectionSvgs?.[0]?.processedRef.mediaType).toBe('image/svg+xml')
    expect(result.projectionSvgs?.[0]?.removed).toEqual([{ kind: 'seam', count: 1 }])
    await expect(tool.execute({
      ...args,
      case_id: 'edge-policy-invalid',
      structure_edge_policy: { drop_edge_kinds: ['curve'] },
    }, { signal: new AbortController().signal } as never)).rejects.toMatchObject({
      name: 'ToolArgsError',
      code: 'INVALID_ARGS',
    })
  })
  it('maps explicit edge kinds and applies seam-only contour policy with original/processed SVG', async () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      '<g fill="none" stroke-width="0.7">',
      '<path d="M 0 0 L 10 0" stroke-width="0.7" data-dsh-edge-kind="outline"/>',
      '<path d="M 0 1 L 10 1" stroke-width="0.7" data-dsh-edge-kind="curve"/>',
      '<path d="M 0 2 L 10 2" stroke-width="0.7" data-dsh-edge-kind="seam"/>',
      '</g>',
      '</svg>',
    ].join('')
    const manifest = baseManifest()
    const manifestView = (manifest['views'] as Record<string, unknown>[])[0] as Record<string, unknown>
    manifestView['pathOwners'] = [0, 0, 0]
    const port = portOf({ manifest, files: { 'fig1_front.svg': svg } })
    const pdir = structurePdir()
    const base = await solveFreeCadProjection(solveInput(pdir, port))
    expect(base.geometry.elements.filter(element => element.owner.kind === 'component').map(element => element.role))
      .toEqual(['outline', 'outline', 'edge'])
    const filtered = await solveFreeCadProjection(solveInput(pdir, port, { edgePolicy: { dropEdgeKinds: ['seam'] } }))
    expect(filtered.geometry.elements.filter(element => element.owner.kind === 'component')).toHaveLength(2)
    expect(filtered.projectionSvgs).toHaveLength(1)
    expect(filtered.projectionSvgs?.[0]?.removed).toEqual([{ kind: 'seam', count: 1 }])
    expect(filtered.projectionSvgs?.[0]?.originalText).toContain('data-dsh-edge-kind="seam"')
    expect(filtered.projectionSvgs?.[0]?.processedText).not.toContain('data-dsh-edge-kind="seam"')
    expect(filtered.projectionSvgs?.[0]?.processedText).toContain('data-dsh-edge-kind="curve"')

    let emptyPolicySent: unknown = 'not-rendered'
    const empty = await solveFreeCadProjection(solveInput(pdir, portOf({
      manifest,
      files: { 'fig1_front.svg': svg },
      onRender: (spec) => { emptyPolicySent = spec.edgePolicy },
    }), { edgePolicy: {} }))
    expect(emptyPolicySent).toBeUndefined()
    expect(empty.projectionSvgs).toBeUndefined()
    expect(empty.geometry).toEqual(base.geometry)

    await expect(solveFreeCadProjection(solveInput(pdir, portOf({
      manifest,
      files: { 'fig1_front.svg': svg.replace('data-dsh-edge-kind="seam"', 'data-dsh-edge-kind="future"') },
    })))).rejects.toThrow(/未知 data-dsh-edge-kind/u)
    await expect(solveFreeCadProjection(solveInput(pdir, port, { edgePolicy: { dropEdgeKinds: ['curve' as never] } })))
      .rejects.toThrow(/只能删除非技术边类别/u)
  })

})
