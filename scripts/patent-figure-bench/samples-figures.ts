/**
 * Benchmark samples for the TypeScript figure pipeline: Graphviz WASM and CLI,
 * render checking, complex-hole geometry and hatching, and Chinese legend
 * wrapping.
 *
 * @module patent-figure-bench/samples-figures
 */

import { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS, renderWithGraphviz } from '@deepseek-ai/dsh-patent-tools/src/figure/graphviz-renderer.ts'
import { renderWithVizWasm } from '@deepseek-ai/dsh-patent-tools/src/figure/viz-wasm-renderer.ts'
import { checkFigureRendering } from '@deepseek-ai/dsh-patent-tools/src/figure/render-check-findings.ts'
import { parseSectionGeometry } from '@deepseek-ai/dsh-patent-tools/src/figure/freecad-section-geometry.ts'
import { readHatchGeometry } from '@deepseek-ai/dsh-patent-tools/src/figure/freecad-hatch-geometry.ts'
import { buildSectionDiagram } from '@deepseek-ai/dsh-patent-tools/src/figure/section-diagram.ts'
import { vectorFigureSvg } from '@deepseek-ai/dsh-patent-tools/src/figure/vector-figure.ts'
import { buildPlotDiagram } from '@deepseek-ai/dsh-patent-tools/src/figure/plot-diagram.ts'
import type { SampleDefinition, SampleRunner } from './sample-types.ts'
import type { SampleOutcome } from './types.ts'
import { fileDigest, readText } from './sample-helpers.ts'
import {
  DENSE_NORMAL_COUNT,
  DENSE_STRESS_COUNT,
  FDP_NORMAL_NODES,
  FDP_STRESS_NODES,
  FLOWCHART_NORMAL_NODES,
  FLOWCHART_STRESS_NODES,
  GEOMETRY_HOLES_STRESS_COUNT,
  HOLES_NORMAL_COUNT,
  HOLES_STRESS_COUNT,
  WRAP_NORMAL_ENTRIES,
  WRAP_STRESS_ENTRIES,
  chinesePlotInput,
  complexGeometryPayload,
  complexHatchCase,
  complexHatchLayoutInput,
  denseAnnotationCase,
  flowchartDot,
  forceDirectedDot,
} from './fixtures.ts'

/** Input common to one Graphviz render sample. */
type GraphvizSampleInput = {
  readonly id: string
  readonly engine: 'graphviz-wasm' | 'graphviz-cli'
  readonly scenario: string
  readonly variant: 'normal' | 'stress'
  readonly runs: number
  readonly dot: string
  readonly startLabel: string
  readonly endLabel: string
}

/**
 * Build a Graphviz render sample that checks SVG presence, labels, and repeat determinism.
 * @param input - DOT source, labels, engine, and run count.
 * @returns Sample definition.
 */
function graphvizSample(input: GraphvizSampleInput): SampleDefinition {
  return {
    id: input.id,
    engine: input.engine,
    scenario: input.scenario,
    variant: input.variant,
    runs: input.runs,
    ...(input.engine === 'graphviz-wasm' ? { warmup: 1 } : {}),
    create(setup): SampleRunner {
      let firstDigest: string | undefined
      return {
        async run(iteration): Promise<SampleOutcome> {
          const filename = `gv-${String(iteration)}`
          let outcome: Awaited<ReturnType<typeof renderWithVizWasm>>
          if (input.engine === 'graphviz-wasm') {
            outcome = await renderWithVizWasm({
              dot: input.dot,
              filename,
              format: 'svg',
              engine: input.scenario === 'large-flowchart-force' ? 'fdp' : 'dot',
              outputDir: setup.dir,
            })
          } else if (setup.host.dot === undefined) {
            outcome = { ok: false as const, code: 'not_installed' as const, error: 'dot CLI not found' }
          } else {
            outcome = await renderWithGraphviz(setup.subprocess, {
              dot: input.dot,
              filename,
              format: 'svg',
              engine: input.scenario === 'large-flowchart-force' ? 'fdp' : 'dot',
              outputDir: setup.dir,
            }, {
              executable: setup.host.dot,
              renderTimeoutMs: DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS,
            })
          }
          const ok = outcome.ok
          const checks: Record<string, boolean | number | string> = {
            rendered: ok,
            dotChars: input.dot.length,
          }
          if (!ok) {
            return {
              correct: false,
              checks: { ...checks, error: outcome.error },
            }
          }
          const svgPath = outcome.path
          const svg = readText(svgPath)
          const digest = fileDigest(svgPath)
          if (firstDigest === undefined) firstDigest = digest
          const hasStart = svg.includes(input.startLabel)
          const hasEnd = svg.includes(input.endLabel)
          const validSvg = svg.includes('<svg') && svg.includes('</svg>')
          const forceDirected = input.scenario === 'large-flowchart-force'
          const deterministic = forceDirected || digest === firstDigest
          return {
            correct: validSvg && hasStart && hasEnd && deterministic,
            checks: { ...checks, validSvg, hasStart, hasEnd, ...(forceDirected ? {} : { deterministic }) },
            details: { svgBytes: svg.length },
          }
        },
      }
    },
  }
}

/**
 * Build the Graphviz WASM and CLI samples for one flowchart shape.
 * @param mode - Hierarchical (`dot`) or force-directed (`fdp`) engine.
 * @returns Definitions for normal and stress runs on both engines.
 */
function graphvizSamples(mode: 'dot' | 'fdp'): SampleDefinition[] {
  const scenario = mode === 'dot' ? 'large-flowchart' : 'large-flowchart-force'
  const normalNodes = mode === 'dot' ? FLOWCHART_NORMAL_NODES : FDP_NORMAL_NODES
  const stressNodes = mode === 'dot' ? FLOWCHART_STRESS_NODES : FDP_STRESS_NODES
  const build = (nodes: number, fontFamily: string): string =>
    mode === 'dot' ? flowchartDot(nodes, fontFamily) : forceDirectedDot(nodes, fontFamily)
  const fontFamily = process.platform === 'darwin' ? 'PingFang SC' : 'Noto Sans CJK SC'
  const normalDot = build(normalNodes, fontFamily)
  const stressDot = build(stressNodes, fontFamily)
  const startLabel = mode === 'dot' ? '开始' : '节点0'
  const endLabel = (nodes: number): string => mode === 'dot' ? '结束' : `节点${String(nodes - 1)}`
  const samples: SampleDefinition[] = []
  for (const engine of ['graphviz-wasm', 'graphviz-cli'] as const) {
    samples.push(
      graphvizSample({
        id: `${engine}-${mode}-normal`,
        engine,
        scenario,
        variant: 'normal',
        runs: 10,
        dot: normalDot,
        startLabel,
        endLabel: endLabel(normalNodes),
      }),
      graphvizSample({
        id: `${engine}-${mode}-stress`,
        engine,
        scenario,
        variant: 'stress',
        runs: mode === 'fdp' ? 3 : 5,
        dot: stressDot,
        startLabel,
        endLabel: endLabel(stressNodes),
      }),
    )
  }
  return samples
}

/**
 * Build a dense-annotation render-check sample.
 * @param count - Leader/text/outline count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function denseAnnotationSample(count: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `render-check-dense-${variant}`,
    engine: 'figure-checks',
    scenario: 'dense-annotations',
    variant,
    runs,
    warmup: 1,
    create(): SampleRunner {
      const fixture = denseAnnotationCase(count)
      return {
        run(): SampleOutcome {
          const report = checkFigureRendering(fixture.svg, { textClearanceMm: 1.5 })
          const crossings = report.findings.filter(finding => finding.check === 'leader-crossing').length
          const notMeasured = report.findings.some(finding => finding.check === 'not-measured')
          return {
            correct: report.textCount === fixture.labelCount
              && crossings === fixture.crossingPairs
              && !notMeasured,
            checks: {
              textCount: report.textCount,
              expectedTexts: fixture.labelCount,
              leaderCrossings: crossings,
              expectedCrossings: fixture.crossingPairs,
              notMeasured,
              totalFindings: report.findings.length,
            },
            details: { findings: report.findings.map(finding => finding.check).join(',') },
          }
        },
      }
    },
  }
}

/**
 * Build a complex-hole section geometry classification sample.
 * @param holeCount - Hole count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function sectionGeometrySample(holeCount: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `section-geometry-holes-${variant}`,
    engine: 'figure-checks',
    scenario: 'complex-holes-geometry',
    variant,
    runs,
    warmup: 1,
    create(): SampleRunner {
      const payload = complexGeometryPayload(holeCount)
      const text = JSON.stringify(payload)
      return {
        run(): SampleOutcome {
          const geometry = parseSectionGeometry(text)
          const region = geometry.regions[0]
          const holes = region?.holes.length ?? 0
          const depthsOk = geometry.rings.every((ring, index) => ring.depth === (index === 0 ? 0 : 1))
          return {
            correct: geometry.rings.length === holeCount + 1 && geometry.regions.length === 1 && holes === holeCount && depthsOk,
            checks: {
              rings: geometry.rings.length,
              expectedRings: holeCount + 1,
              regions: geometry.regions.length,
              holes,
              expectedHoles: holeCount,
              depthsOk,
              payloadChars: text.length,
            },
          }
        },
      }
    },
  }
}

/**
 * Build a complex-hole hatch validation sample.
 * @param holeCount - Hole count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function hatchValidationSample(holeCount: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `section-hatch-holes-${variant}`,
    engine: 'figure-checks',
    scenario: 'complex-holes-hatch',
    variant,
    runs,
    warmup: 1,
    create(): SampleRunner {
      const fixture = complexHatchCase(holeCount)
      return {
        run(): SampleOutcome {
          const geometry = readHatchGeometry(fixture.payload, fixture.request)
          const count = geometry.regionCounts[0] ?? 0
          return {
            correct: count === fixture.segments.length && geometry.segments.length === fixture.segments.length,
            checks: {
              segments: geometry.segments.length,
              expectedSegments: fixture.segments.length,
              holes: holeCount,
            },
          }
        },
      }
    },
  }
}

/**
 * Build a complex-hole section layout and render-check sample.
 * @param holeCount - Hole count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function sectionLayoutSample(holeCount: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `section-layout-holes-${variant}`,
    engine: 'figure-checks',
    scenario: 'complex-holes-layout',
    variant,
    runs,
    warmup: 1,
    create(): SampleRunner {
      const fixture = complexHatchCase(holeCount)
      return {
        run(): SampleOutcome {
          const spec = buildSectionDiagram(complexHatchLayoutInput(fixture))
          const svg = vectorFigureSvg(spec)
          const report = checkFigureRendering(svg, { textClearanceMm: 1.5 })
          const notMeasured = report.findings.some(finding => finding.check === 'not-measured')
          const blocking = report.findings.filter(finding => finding.advisory !== true).length
          return {
            correct: !notMeasured && blocking === 0,
            checks: {
              holes: holeCount,
              notMeasured,
              blockingFindings: blocking,
              svgBytes: svg.length,
            },
          }
        },
      }
    },
  }
}

/**
 * Build a Chinese legend-wrapping plot sample.
 * @param entryCount - Legend entry count.
 * @param longLabels - Whether legend names are long Chinese phrases.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function plotWrapSample(
  entryCount: number,
  longLabels: boolean,
  variant: 'normal' | 'stress',
  runs: number,
): SampleDefinition {
  return {
    id: `plot-chinese-wrap-${variant}`,
    engine: 'figure-checks',
    scenario: 'chinese-wrap',
    variant,
    runs,
    warmup: 1,
    create(): SampleRunner {
      const input = chinesePlotInput(entryCount, longLabels)
      const names = input.series.map(series => series.name ?? '')
      return {
        run(): SampleOutcome {
          const spec = buildPlotDiagram(input)
          const svg = vectorFigureSvg(spec)
          const present = names.every(name => svg.includes(name))
          return {
            correct: present && svg.includes('<svg') && svg.includes('</svg>'),
            checks: {
              entries: entryCount,
              allNamesPresent: present,
              widthMm: spec.widthMm,
              heightMm: spec.heightMm,
              svgBytes: svg.length,
            },
          }
        },
      }
    },
  }
}

/** All TypeScript figure pipeline sample definitions. */
export function figureSamples(): SampleDefinition[] {
  return [
    ...graphvizSamples('dot'),
    ...graphvizSamples('fdp'),
    denseAnnotationSample(DENSE_NORMAL_COUNT, 'normal', 10),
    denseAnnotationSample(DENSE_STRESS_COUNT, 'stress', 5),
    sectionGeometrySample(HOLES_NORMAL_COUNT, 'normal', 10),
    sectionGeometrySample(GEOMETRY_HOLES_STRESS_COUNT, 'stress', 5),
    hatchValidationSample(HOLES_NORMAL_COUNT, 'normal', 10),
    hatchValidationSample(HOLES_STRESS_COUNT, 'stress', 5),
    sectionLayoutSample(HOLES_NORMAL_COUNT, 'normal', 10),
    sectionLayoutSample(HOLES_STRESS_COUNT, 'stress', 5),
    plotWrapSample(WRAP_NORMAL_ENTRIES, false, 'normal', 10),
    plotWrapSample(WRAP_STRESS_ENTRIES, true, 'stress', 5),
  ]
}
