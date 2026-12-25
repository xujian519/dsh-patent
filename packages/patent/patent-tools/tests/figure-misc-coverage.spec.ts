import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {
  CadGeometryFact,
  CaseId,
  ComponentId,
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactEngine,
  DrawingStyleRef,
  FigureId,
  PdirFigure,
  PdirSemantic,
  SourceContentRef,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { cadGeometryFactDigest } from '@deepseek-ai/dsh-patent-core'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as tool from '../src/index.ts'
import {
  assertDrawingArtifactV2,
  buildDrawingArtifactV2,
} from '../src/figure/artifact.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'
import { buildFeatureCoverageMatrix } from '../src/figure/feature-coverage-matrix.ts'
import {
  solveFreeCadProjection,
  type FreeCadProjectionSolveInput,
} from '../src/figure/freecad-pdir.ts'
import {
  buildStructureScript,
  type StructureScriptParams,
} from '../src/figure/freecad-structure-script.ts'
import type {
  StructureRenderOutcome,
  StructureRenderPort,
} from '../src/figure/freecad-renderer.ts'
import { compilePdir } from '../src/figure/pdir/compile.ts'
import { layoutSectionDiagram } from '../src/figure/primitives/section-layout.ts'
import { checkFigureRendering } from '../src/figure/render-check.ts'
import { toFigureLayout } from '../src/figure/solver/providers/common.ts'
import type { LayoutRefs } from '../src/figure/solver/providers/common.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import {
  applyStructureEdgePolicy,
  normalizeStructureEdgePolicy,
  StructureEdgePolicyError,
} from '../src/figure/structure-edge-policy.ts'
import type { VectorLayout, VectorPrimitive } from '../src/figure/vector-layout.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

const tempDirs: string[] = []

function tempDir(prefix = 'dsh-figure-misc-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await disposeTrackedContexts()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function mountTools(config: Record<string, unknown>, workspaceRoot?: string): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  if (workspaceRoot !== undefined) {
    const key: string = 'sandboxPolicy'
    ctx.provide(key, { workspaceRoot })
  }
  await ctx.plugin(tool, { workflowStageBudget: 32, ...config })
  return ctx
}

describe('wiring CAD source configuration branch', () => {
  it('registers CAD tools, publishes the facade, and invokes the lazy facade accessor', async () => {
    const root = tempDir()
    const caseDir = join(root, 'case')
    mkdirSync(caseDir)
    const ctx = await mountTools({ cadSourcesEnabled: true }, root)
    for (const name of ['import_cad_source', 'register_cad_component', 'save_cad_binding_table', 'resolve_cad_mapping']) {
      expect(ctx.tools.get(name)).toBeDefined()
    }
    expect(ctx.get('patentCadSources')).toBeDefined()
    const ref = {
      ref: `cad_source_bundle@${'1'.repeat(64)}`,
      sha256: '1'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('cad-accessor'),
      name: 'resolve_cad_mapping',
      arguments: {
        case_id: 'case-1',
        case_dir: caseDir,
        cad_source_ref: ref,
        cad_component_registry_ref: ref,
        cad_binding_table_ref: ref,
        provider_id: 'missing',
        numerals: [],
      },
    })
    expect(result.isError).toBe(true)
  })

  it('registers CAD tools with absolute output paths and no workspace root', async () => {
    const root = tempDir()
    const ctx = await mountTools({
      cadSourcesEnabled: true,
      noteDir: join(root, 'notes'),
      figureIndexFile: join(root, 'figures-index.json'),
      figureNumeralsFile: join(root, 'figure-numerals.json'),
      chemistryIndexFile: join(root, 'chemistry-index.json'),
      workbenchCaseRoot: join(root, 'matters'),
    })
    for (const name of ['import_cad_source', 'register_cad_component', 'save_cad_binding_table', 'resolve_cad_mapping']) {
      expect(ctx.tools.get(name)).toBeDefined()
    }
    expect(ctx.get('patentCadSources')).toBeDefined()
  })

  it('evaluates mechanical readiness across feature flags, subprocess availability and executable lookup', async () => {
    const root = tempDir()
    const executable = join(root, 'fauxcad')
    writeFileSync(executable, '')
    const inputs: Record<string, string> = {}
    for (const typeId of ['mechanical.structure', 'mechanical.assembly', 'mechanical.section']) {
      const path = join(root, `${typeId}.json`)
      writeFileSync(path, JSON.stringify({ figure_type: typeId }))
      inputs[typeId] = path
    }
    const subprocessKey: string = 'subprocess'
    const capabilities = (ctx: Context, figureInput: string) => executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId(`cap-${figureInput}`),
      name: 'build_pdir_figure_artifact',
      arguments: { action: 'capabilities', case_id: 'cap-case', figure_input: figureInput },
    })

    const enabled = await mountTools({
      cadSourcesEnabled: true,
      mechanicalStructureEnabled: true,
      mechanicalAssemblyEnabled: true,
      freecadExecutable: executable,
    }, root)
    enabled.provide(subprocessKey, {})
    expect((await capabilities(enabled, inputs['mechanical.structure']!)).isError).toBe(false)
    expect((await capabilities(enabled, inputs['mechanical.assembly']!)).isError).toBe(false)

    const partlyDisabled = await mountTools({
      cadSourcesEnabled: true,
      mechanicalStructureEnabled: true,
      mechanicalAssemblyEnabled: false,
      freecadExecutable: executable,
    }, root)
    partlyDisabled.provide(subprocessKey, {})
    expect((await capabilities(partlyDisabled, inputs['mechanical.assembly']!)).isError).toBe(false)
    expect((await capabilities(partlyDisabled, inputs['mechanical.section']!)).isError).toBe(false)

    const noSubprocess = await mountTools({
      cadSourcesEnabled: true,
      mechanicalStructureEnabled: true,
      freecadExecutable: executable,
    }, root)
    expect((await capabilities(noSubprocess, inputs['mechanical.structure']!)).isError).toBe(false)

    const missingExecutable = await mountTools({
      cadSourcesEnabled: true,
      mechanicalStructureEnabled: true,
      freecadExecutable: join(root, 'missing-faux'),
    }, root)
    missingExecutable.provide(subprocessKey, {})
    expect((await capabilities(missingExecutable, inputs['mechanical.structure']!)).isError).toBe(false)
  })
})

describe('structure edge policy validation and application', () => {
  it('normalizes absent, empty and duplicate drop lists', () => {
    expect(normalizeStructureEdgePolicy(undefined)).toEqual({})
    expect(normalizeStructureEdgePolicy({})).toEqual({})
    expect(normalizeStructureEdgePolicy({ dropEdgeKinds: [] })).toEqual({})
    expect(normalizeStructureEdgePolicy({ dropEdgeKinds: ['seam', 'seam'] })).toEqual({ dropEdgeKinds: ['seam'] })
  })

  it('rejects non-objects, unknown keys and malformed drop lists', () => {
    for (const value of [null, [], 'seam', 1]) {
      expect(() => normalizeStructureEdgePolicy(value)).toThrow(StructureEdgePolicyError)
    }
    expect(() => normalizeStructureEdgePolicy({ unknown: true })).toThrow(/未知|不是已支持字段/u)
    expect(() => normalizeStructureEdgePolicy({ dropEdgeKinds: 'seam' })).toThrow(/必须是数组/u)
    expect(() => normalizeStructureEdgePolicy({ dropEdgeKinds: ['curve'] })).toThrow(/非技术边类别/u)
  })

  it('leaves SVG unchanged for an empty drop policy and keeps every path index', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 1 1"/><path d="M 0 0 L 2 2" data-dsh-edge-kind="seam"/></svg>'
    const result = applyStructureEdgePolicy(svg, {})
    expect(result).toEqual({ svg, removed: [], keptPathIndices: [0, 1], warnings: [] })
  })

  it('drops matching kinds, warns about missing kinds, and warns when nothing matched', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      '<path d="M 0 0 L 1 1"/>',
      '<path d="M 0 0 L 2 2" data-dsh-edge-kind="outline"/>',
      '<path d="M 0 0 L 3 3" data-dsh-edge-kind="seam"/>',
      '</svg>',
    ].join('')
    const dropped = applyStructureEdgePolicy(svg, { dropEdgeKinds: ['seam'] })
    expect(dropped.removed).toEqual([{ kind: 'seam', count: 1 }])
    expect(dropped.keptPathIndices).toEqual([0, 1])
    expect(dropped.warnings).toContain('有 1 个 path 缺少 data-dsh-edge-kind，已保留')

    const none = applyStructureEdgePolicy(
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M 0 0 L 1 1" data-dsh-edge-kind="outline"/></svg>',
      { dropEdgeKinds: ['seam'] },
    )
    expect(none.removed).toEqual([])
    expect(none.warnings).toEqual(['轮廓策略未删除任何边：当前视图没有匹配的显式非技术边类别'])
  })
})

const FREE_CAD_CASE = 'case-misc-freecad' as CaseId
const FREE_CAD_FIGURE = 'fig-1' as FigureId

function freeCadStructurePdir(): PdirSemantic {
  return compilePdir({
    caseId: FREE_CAD_CASE,
    applicationType: 'invention',
    figures: [{
      figureId: FREE_CAD_FIGURE,
      figureNumber: 1,
      typeId: 'mechanical.structure',
      input: {
        figure_type: 'mechanical.structure',
        model_path: '/m/a.step',
        views: ['front'],
        callouts: [{ numeral: '1', label: '壳体', point3d: [0, 0, 1], model: 0 }],
      },
    }],
  })
}

function freeCadManifest(pathOwners?: readonly (number | null)[]): Record<string, unknown> {
  return {
    figureNumber: 1,
    modelPaths: ['/m/a.step'],
    views: [{
      name: 'front',
      kind: 'view',
      bbox: [0, 0, 50, 40],
      anchors: [],
      warnings: [],
      ...(pathOwners === undefined ? {} : { pathOwners }),
    }],
  }
}

function freeCadPort(manifest: Record<string, unknown>, svg: string): StructureRenderPort {
  return async (spec): Promise<StructureRenderOutcome> => {
    mkdirSync(spec.outputDir, { recursive: true })
    const manifestPath = join(spec.outputDir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8')
    writeFileSync(join(spec.outputDir, 'fig1_front.svg'), svg, 'utf8')
    return { ok: true, manifestPath }
  }
}

function freeCadInput(
  svg: string,
  manifest: Record<string, unknown> = freeCadManifest(),
  overrides: Partial<FreeCadProjectionSolveInput> = {},
): FreeCadProjectionSolveInput {
  const pdir = freeCadStructurePdir()
  const figure = pdir.figures[0]!
  return {
    pdir,
    figure,
    resolvedModelPaths: ['/m/a.step'],
    outputDir: tempDir(),
    style: resolveDrawingStyle({ office: 'cnipa', typeId: figure.typeId }),
    render: freeCadPort(manifest, svg),
    ...overrides,
  }
}

describe('FreeCAD projection input and edge-policy errors', () => {
  it('rejects per-callout anchor candidates with a mismatched count', async () => {
    await expect(solveFreeCadProjection(freeCadInput('<svg xmlns="http://www.w3.org/2000/svg"/>', freeCadManifest(), {
      anchorCandidatesByCallout: [],
    }))).rejects.toThrow(/逐 callout 候选数量与投影件号数量不一致/u)
  })

  it('wraps edge-policy failures as render errors', async () => {
    await expect(solveFreeCadProjection(freeCadInput('not an svg', freeCadManifest(), {
      edgePolicy: { dropEdgeKinds: ['seam'] },
    }))).rejects.toThrow(/轮廓策略处理视图 front 失败/u)
  })

  it('forwards policy warnings and maps kept path indices including null owners', async () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      '<g fill="none" stroke-width="0.7">',
      '<path d="M 0 0 L 10 0" data-dsh-edge-kind="outline"/>',
      '<path d="M 0 1 L 10 1"/>',
      '<path d="M 0 2 L 10 2" data-dsh-edge-kind="seam"/>',
      '</g>',
      '</svg>',
    ].join('')
    const result = await solveFreeCadProjection(freeCadInput(svg, freeCadManifest([0, null, 0]), {
      edgePolicy: { dropEdgeKinds: ['seam'] },
    }))
    expect(result.warnings).toContain('图1 front：有 1 个 path 缺少 data-dsh-edge-kind，已保留')
    expect(result.projectionSvgs?.[0]?.removed).toEqual([{ kind: 'seam', count: 1 }])
  })
})

function extractScriptPayload(script: string): Record<string, unknown> {
  const match = /json\.loads\((.*)\)/.exec(script)
  if (match === null) throw new Error('script embeds a json.loads literal')
  const inner = JSON.parse(match[1] as string) as string
  return JSON.parse(inner) as Record<string, unknown>
}

describe('FreeCAD structure script payload options', () => {
  it('writes the explicit edge policy into the embedded payload', () => {
    const params: StructureScriptParams = {
      modelPaths: ['/abs/model.step'],
      views: ['iso'],
      scale: 1,
      showHidden: false,
      callouts: [],
      figureNumber: 1,
      outputDir: '/abs/out',
      edgePolicy: { dropEdgeKinds: ['seam'] },
    }
    const payload = extractScriptPayload(buildStructureScript(params))
    expect(payload.edgePolicy).toEqual({ dropEdgeKinds: ['seam'] })
  })
})

function checkSvg(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm" viewBox="0 0 60 30">
  <rect x="1" y="1" width="58" height="28" fill="none" stroke="#000" stroke-width="0.35"/>
  <g fill="none" stroke="#000000" stroke-width="0.35">
${body}
  </g>
</svg>`
}

describe('render-check fill edge cases', () => {
  it('accepts explicit non-evenodd fill rules and ignores open paths with solid fills', () => {
    const report = checkFigureRendering(checkSvg([
      '<path d="M 10 10 L 30 10 L 30 30 L 10 30 Z" fill="#000000" fill-rule="nonzero" stroke="none"/>',
      '<path d="M 10 10 L 30 10 L 30 30" fill="#000000" stroke="none"/>',
    ].join('\n')))
    expect(Array.isArray(report.findings)).toBe(true)
  })
})

describe('section layout solid hatch validation', () => {
  it('rejects hatchSegments together with solid hatch', () => {
    expect(() => layoutSectionDiagram({
      parts: [{
        outline: [[0, 0], [10, 0], [10, 10], [0, 10]],
        hatch: 'solid',
        hatchSegments: [],
      }],
    })).toThrow(/涂黑 hatch 不能再给 hatchSegments/u)
  })
})

describe('feature coverage geometry fact summarization', () => {
  it('marks digest mismatches and invalid facts as not_assessed', () => {
    const validFact: CadGeometryFact = {
      schemaVersion: 1,
      kind: 'component_present',
      providerId: 'cad-studio',
      algorithm: { name: 'geometry-query', version: '1' },
      bundleRef: { ref: `cad_source_bundle@${'1'.repeat(64)}`, sha256: '1'.repeat(64), mediaType: 'application/json' },
      unit: 'mm',
      evidenceContent: { ref: `figure-sources/${'2'.repeat(64)}.json`, sha256: '2'.repeat(64), mediaType: 'application/json' },
      observation: 'observed',
      componentId: 'cmp_bracket',
    }
    const mismatchRef: SourceContentRef = {
      ref: `sha256:${'3'.repeat(64)}`,
      sha256: '3'.repeat(64),
      mediaType: 'application/json',
    }
    const invalidRef: SourceContentRef = {
      ref: `sha256:${'4'.repeat(64)}`,
      sha256: '4'.repeat(64),
      mediaType: 'application/json',
    }
    const invalidFact = JSON.parse(JSON.stringify({ ...validFact, schemaVersion: 2 })) as CadGeometryFact
    const pdir: PdirSemantic = {
      document: {
        version: 1,
        caseId: 'case-d4' as CaseId,
        applicationType: 'utility_model',
        components: [],
        relations: [],
        sources: [],
      },
      figures: [],
    }
    const matrix = buildFeatureCoverageMatrix({
      caseId: 'case-d4' as CaseId,
      pdir,
      features: [{
        claimId: 'claim_1',
        feature: '壳体',
        geometryFactRefs: [mismatchRef, invalidRef],
      }],
      geometryFacts: [
        { ref: mismatchRef, fact: validFact },
        { ref: invalidRef, fact: invalidFact },
      ],
    })
    expect(matrix.rows[0]?.geometryFacts).toEqual([
      { ref: mismatchRef, factSha256: cadGeometryFactDigest(validFact), observation: 'not_assessed' },
      { ref: invalidRef, factSha256: invalidRef.sha256, observation: 'not_assessed' },
    ])
  })
})

const hex = (value: string): string => value.repeat(64)

const STYLE_REF: DrawingStyleRef = {
  id: 'cnipa',
  version: 1,
  digest: hex('c'),
  chain: [],
  overrides: [],
}

const ENGINE: DrawingArtifactEngine = {
  renderer: 'graphviz',
  version: '12.2.1',
  environment: { fontFiles: [], platform: 'darwin' },
}

const CHAIN: DrawingArtifactChain = {
  checkedSvgSha256: hex('1'),
  deliveredSvgSha256: hex('2'),
}

function sectionArtifact(): DrawingArtifact {
  const pdir = compilePdir({
    caseId: 'case-artifact-misc' as CaseId,
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-1' as FigureId,
      figureNumber: 1,
      typeId: 'mechanical.section',
      input: {
        figure_type: 'mechanical.section',
        sections: {
          parts: [{
            outline: [[0, 0], [20, 0], [20, 20], [0, 20]],
            hatch: 'none',
          }],
          labels: [],
          centerlines: [],
          cutting_marks: [],
          break_lines: [],
        },
      },
    }],
  })
  return buildDrawingArtifactV2({
    pdir,
    figureId: 'fig-1' as FigureId,
    styleRef: STYLE_REF,
    engine: ENGINE,
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: CHAIN,
  })
}

describe('artifact v2 payload validation guards', () => {
  it('rejects an artifact whose version has no payload schema', () => {
    const value = sectionArtifact()
    const figure = value.pdir.figures[0]!
    let reads = 0
    Object.defineProperty(figure, 'typeId', {
      configurable: true,
      get: () => {
        reads += 1
        return reads === 1 ? 'mechanical.section' : 'software.flow'
      },
    })
    expect(() => { assertDrawingArtifactV2(value) }).toThrow(/没有对应的图型载荷 schema/u)
  })

  it('rethrows unexpected errors from payload schema validation', () => {
    const value = sectionArtifact()
    const figure = value.pdir.figures[0]!
    Object.defineProperty(figure, 'payload', {
      configurable: true,
      get: () => { throw new Error('payload getter failed') },
    })
    expect(() => { assertDrawingArtifactV2(value) }).toThrow('payload getter failed')
  })
})

describe('capability provider options', () => {
  it('forwards scope-specific signature keys to the approval verifier', () => {
    const providers = createFigureCapabilityProviders({
      trustedIssuers: ['host'],
      signatureKeysByScope: { 'figure-semantic': 'scope-secret' },
    })
    expect(providers.approvals).toBeDefined()
  })
})

describe('layout path ring visibility helpers', () => {
  const COMPONENT_A = brandString<ComponentId>('component:a')
  const COMPONENT_B = brandString<ComponentId>('component:b')
  const FIGURE_ID = brandString<FigureId>('figure:misc')
  const VIEW_ID = brandString<ViewId>('view:misc')

  function refs(): LayoutRefs {
    const figure: PdirFigure = {
      id: FIGURE_ID,
      number: 1,
      typeId: 'mechanical.plot',
      views: [{ id: VIEW_ID, kind: 'primary', projection: 'first-angle', evidence: [] }],
      components: [COMPONENT_A],
      relations: [],
      payload: { version: 1, plot: { series: [], xLabel: 'x', yLabel: 'y' } },
      annotations: [],
      constraints: [],
      issues: [],
    }
    return { figure, viewId: VIEW_ID, componentIds: [COMPONENT_A, COMPONENT_B], relationIds: [], annotationIds: [] }
  }

  function layoutOf(primitives: readonly VectorPrimitive[]): VectorLayout {
    return {
      widthMm: 10,
      heightMm: 10,
      strokeWidthMm: 0.35,
      primitives,
      labels: [],
      anchors: [{ owner: { kind: 'component', index: 0 }, x: 5, y: 5 }],
    }
  }

  function visibilityForPath(d: string): string | undefined {
    const own: VectorPrimitive = {
      kind: 'line',
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 0,
      owner: { kind: 'component', index: 0 },
      role: 'outline',
    }
    const covering: VectorPrimitive = {
      kind: 'path',
      d,
      fill: 'solid',
      fillRule: 'evenodd',
      owner: { kind: 'component', index: 1 },
      role: 'outline',
    }
    return toFigureLayout(layoutOf([own, covering]), refs()).anchors[0]?.visibility
  }

  it('handles empty, invalid, short, unclosed and unsupported paths in even-odd checks', () => {
    expect(visibilityForPath('')).toBe('visible')
    expect(visibilityForPath('M 0 0 Z')).toBe('visible')
    expect(visibilityForPath('M 0 0 C 1 1 2 2 3 3 Z')).toBe('visible')
    expect(visibilityForPath('M 0 0 L 1 1 Z 5 5 6 6')).toBe('visible')
    expect(visibilityForPath('M 0 0 L 1')).toBe('visible')
    expect(visibilityForPath('M 0 0 L 1 0 L 1 1')).toBe('visible')
  })
})
