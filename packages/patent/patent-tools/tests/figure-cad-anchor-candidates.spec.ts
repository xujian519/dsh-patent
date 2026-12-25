import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core'
import type { StructureAnchorCandidate } from '../src/figure/freecad-structure-script.ts'
import { buildStructureScript, type StructureScriptParams } from '../src/figure/freecad-structure-script.ts'
import type { StructureRenderPort } from '../src/figure/freecad-renderer.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { solveFreeCadProjection } from '../src/figure/freecad-pdir.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import type { PdirGeometry } from '@deepseek-ai/dsh-patent-core'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-anchor-candidates-'))
  dirs.push(dir)
  return dir
}

function extractPayload(script: string): Record<string, unknown> {
  const match = /json\.loads\((.*)\)/.exec(script)
  expect(match).not.toBeNull()
  return JSON.parse(JSON.parse(match![1] as string) as string) as Record<string, unknown>
}

function pdir() {
  return compilePdir({
    caseId: 'case-candidates' as CaseId,
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      typeId: 'mechanical.structure',
      input: {
        figure_type: 'mechanical.structure',
        model_path: '/m/a.step',
        views: ['front', 'rear'],
        callouts: [
          { numeral: '1', label: '底座', point3d: [0, 0, 1], model: 0 },
          { numeral: '2', label: '罩盖', point3d: [0, 0, 2], model: 0 },
        ],
      },
    }],
  })
}

function visibilityPort(
  byView: Readonly<Record<string, Readonly<Record<number, 'visible' | 'occluded' | 'not_assessed'>>>>,
): StructureRenderPort {
  return async (spec) => {
    mkdirSync(spec.outputDir, { recursive: true })
    const views = spec.views.map((name) => {
      const path = join(spec.outputDir, `fig${String(spec.figureNumber)}_${name}.svg`)
      const statuses = byView[name] ?? {}
      const anchors = spec.callouts.map((callout, index) => ({
        numeral: callout.numeral,
        label: callout.label ?? '',
        callout: index,
        model: index,
        point3d: [...(callout.point3d ?? [0, 0, 0])],
        point2d: [5, 5],
        visibility: statuses[index] ?? 'visible',
      }))
      const calloutSvg = spec.callouts.flatMap((callout, index) => {
        if ((statuses[index] ?? 'visible') !== 'visible') return []
        return [
          `<line x1="2" y1="2" x2="5" y2="5" data-dsh-role="leader" data-dsh-callout="${String(index)}" stroke-width="0.2"/>`,
          `<text x="5" y="5" text-anchor="middle" data-dsh-role="numeral" data-dsh-callout="${String(index)}">${callout.numeral}</text>`,
        ]
      })
      writeFileSync(path, [
        '<svg xmlns="http://www.w3.org/2000/svg">',
        '<path d="M 0 0 L 10 0" stroke-width="0.7"/>',
        ...calloutSvg,
        '</svg>',
      ].join(''))
      return { name, kind: 'view', bbox: [0, 0, 20, 20], anchors, pathOwners: [0], path } as const
    })
    const manifestPath = join(spec.outputDir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify({
      figureNumber: spec.figureNumber,
      modelPaths: [...spec.modelPaths],
      generator: 'freecad-structure',
      views,
    }))
    return { ok: true, manifestPath }
  }
}

async function solve(
  port: StructureRenderPort,
  candidates?: readonly (readonly StructureAnchorCandidate[])[],
): Promise<PdirGeometry> {
  const document = pdir()
  const figure = document.figures[0]!
  const result = await solveFreeCadProjection({
    pdir: document,
    figure,
    resolvedModelPaths: ['/m/a.step'],
    outputDir: tempDir(),
    style: resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.structure' }),
    render: port,
    ...(candidates === undefined ? {} : { anchorCandidatesByCallout: candidates }),
  })
  return result.geometry
}

describe('source-bound per-view anchor candidates', () => {
  it('serializes candidates only when supplied and keeps the old payload key set unchanged', () => {
    const base: StructureScriptParams = {
      modelPaths: ['/abs/model.step'],
      views: ['front'],
      scale: 1,
      showHidden: false,
      callouts: [{ numeral: '1', point3d: [0, 0, 1], model: 0 }],
      figureNumber: 1,
      outputDir: '/abs/out',
    }
    const plain = extractPayload(buildStructureScript(base)) as { callouts: Record<string, unknown>[] }
    expect(plain.callouts[0]).not.toHaveProperty('anchorCandidates')
    const withCandidates = extractPayload(buildStructureScript({
      ...base,
      anchorCandidatesByCallout: [[{ ruleId: 'r1', priority: 0, point3d: [0, 0, 1] }]],
    })) as { callouts: { anchorCandidates: unknown[] }[] }
    expect(withCandidates.callouts[0]?.anchorCandidates).toEqual([
      { ruleId: 'r1', priority: 0, point3d: [0, 0, 1] },
    ])
  })

  it('omits an occluded callout from one view, keeps the result per-view and passes coverage from another view', async () => {
    const candidates: readonly (readonly StructureAnchorCandidate[])[] = [
      [{ ruleId: 'base-rule', priority: 0, point3d: [0, 0, 1] }],
      [{ ruleId: 'cover-rule', priority: 0, point3d: [0, 0, 2] }],
    ]
    const geometry = await solve(visibilityPort({
      front: { 0: 'visible', 1: 'occluded' },
      rear: { 0: 'visible', 1: 'visible' },
    }), candidates)
    const figure = pdir().figures[0]!
    const frontId = figure.views.find(view => view.name === 'front')!.id
    const rearId = figure.views.find(view => view.name === 'rear')!.id
    const cover = figure.components[1]!
    expect(geometry.anchors.find(anchor => anchor.viewId === frontId && anchor.componentId === cover)?.visibility).toBe('occluded')
    expect(geometry.anchors.find(anchor => anchor.viewId === rearId && anchor.componentId === cover)?.visibility).toBe('visible')
    expect(geometry.elements.filter(element =>
      element.viewId === frontId
      && element.owner.kind === 'component'
      && element.owner.id === cover
      && (element.role === 'leader' || element.role === 'numeral'))).toHaveLength(0)
    expect(geometry.elements.filter(element =>
      element.viewId === rearId
      && element.owner.kind === 'component'
      && element.owner.id === cover
      && (element.role === 'leader' || element.role === 'numeral')).length).toBeGreaterThan(0)
  })

  it('blocks source-bound builds when every view is occluded or not assessed, while old unbound calls keep legacy behavior', async () => {
    const candidates: readonly (readonly StructureAnchorCandidate[])[] = [
      [{ ruleId: 'base-rule', priority: 0, point3d: [0, 0, 1] }],
      [{ ruleId: 'cover-rule', priority: 0, point3d: [0, 0, 2] }],
    ]
    for (const unavailable of ['occluded', 'not_assessed'] as const) {
      const port = visibilityPort({
        front: { 0: 'visible', 1: unavailable },
        rear: { 0: 'visible', 1: unavailable },
      })
      await expect(solve(port, candidates)).rejects.toMatchObject({ code: 'layout-invalid' })
      await expect(solve(port)).resolves.toBeDefined()
    }
  })
})
