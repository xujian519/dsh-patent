/**
 * Benchmark samples for the external engines: Inkscape text-to-path and PNG
 * export, Chromium rasterization, the render_figures batch script, and the
 * Python filing build/verify engine.
 *
 * @module patent-figure-bench/samples-external
 */

import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_ENGINE_TIMEOUT_MS, buildFiling, defaultSpecPath, defaultTemplatePath, verifyFiling } from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions, VerifyEngineOptions } from '@deepseek-ai/dsh-patent-filing'
import { renderWithVizWasm } from '@deepseek-ai/dsh-patent-tools/src/figure/viz-wasm-renderer.ts'
import { exportWithInkscape, outlineSvgText } from '@deepseek-ai/dsh-patent-tools/src/figure/inkscape-renderer.ts'
import { textWidthMm } from '@deepseek-ai/dsh-patent-tools/src/figure/primitives/glyph-box.ts'
import type { SampleDefinition, SampleRunner, SampleSetup } from './sample-types.ts'
import type { SampleOutcome } from './types.ts'
import { isRecord, pngSize, readText, runCommand } from './sample-helpers.ts'
import {
  FLOWCHART_NORMAL_NODES,
  OUTLINE_CAP_MINIMAL_NODES,
  OUTLINE_STRESS_NODES,
  FONT_METRIC_CJK_STRINGS,
  FONT_METRIC_STRINGS,
  FONT_SIZE_MM,
  flowchartDot,
  fontMetricSvg,
  parseInkscapeQueryWidthsMm,
  solidPng,
  svgPixelSize,
} from './fixtures.ts'

/** Raster scale used by the production filing pipeline by default. */
const RASTER_SCALE = 3

/**
 * Fetch a required host executable or fail with a clear benchmark error.
 * @param path - Resolved executable path.
 * @param label - Engine label for the error.
 * @returns Executable path.
 */
function requireExecutable(path: string | undefined, label: string): string {
  if (path === undefined) throw new Error(`宿主缺少基准所需的 ${label}`)
  return path
}

/**
 * Generate a rendered SVG file through the production WASM engine.
 * @param dir - Output directory.
 * @param name - File stem.
 * @param dot - DOT source.
 * @returns Path to the rendered SVG.
 */
async function renderSvgFixture(dir: string, name: string, dot: string): Promise<string> {
  const outcome = await renderWithVizWasm({
    dot,
    filename: name,
    format: 'svg',
    engine: 'dot',
    outputDir: dir,
  })
  if (!outcome.ok) throw new Error(`基准输入 SVG 生成失败：${outcome.error}`)
  return outcome.path
}

/**
 * Build an Inkscape text-to-path sample.
 * @param nodes - Flowchart node count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function inkscapeOutlineSample(nodes: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `inkscape-outline-${variant}`,
    engine: 'inkscape',
    scenario: 'large-flowchart-outline',
    variant,
    runs,
    async create(setup): Promise<SampleRunner> {
      const executable = requireExecutable(setup.host.inkscape, 'Inkscape')
      const fontFamily = setup.host.fontFamily
      const sourcePath = await renderSvgFixture(
        setup.dir,
        `outline-${variant}-source`,
        flowchartDot(nodes, fontFamily),
      )
      const source = readText(sourcePath)
      return {
        async run(iteration): Promise<SampleOutcome> {
          const workPath = join(setup.dir, `outline-${variant}-${String(iteration)}.svg`)
          writeFileSync(workPath, source, 'utf8')
          const outcome = await outlineSvgText(setup.subprocess, { path: workPath }, {
            executable,
            renderTimeoutMs: 30_000,
          })
          if (!outcome.ok) {
            return {
              correct: false,
              checks: { outlined: false, error: outcome.error },
            }
          }
          const output = readText(workPath)
          const hasText = /<(?:[\w.-]+:)?text[\s/>]/i.test(output)
          const hasPath = output.includes('<path')
          const bytes = statSync(workPath).size
          return {
            correct: !hasText && hasPath && bytes > source.length,
            checks: {
              outlined: true,
              hasText,
              hasPath,
              inputBytes: source.length,
              outputBytes: bytes,
              nodes,
            },
          }
        },
      }
    },
  }
}

/**
 * Build the minimal counterexample where Inkscape outlining exceeds the SVG output cap.
 * @returns Sample definition; correct means the 2,000,000-byte cap rejection reproduced.
 */
function inkscapeOutlineCapSample(): SampleDefinition {
  return {
    id: 'inkscape-outline-cap-62',
    engine: 'inkscape',
    scenario: 'large-flowchart-outline-cap',
    variant: 'comparison',
    runs: 1,
    async create(setup): Promise<SampleRunner> {
      const executable = requireExecutable(setup.host.inkscape, 'Inkscape')
      const minimalNodes = OUTLINE_CAP_MINIMAL_NODES
      const belowNodes = minimalNodes - 1
      const sourcePath = await renderSvgFixture(
        setup.dir,
        'outline-cap-source',
        flowchartDot(minimalNodes, setup.host.fontFamily),
      )
      const belowPath = await renderSvgFixture(
        setup.dir,
        'outline-below-cap-source',
        flowchartDot(belowNodes, setup.host.fontFamily),
      )
      const source = readText(sourcePath)
      const belowSource = readText(belowPath)
      return {
        async run(): Promise<SampleOutcome> {
          const belowWork = join(setup.dir, 'outline-below.svg')
          writeFileSync(belowWork, belowSource, 'utf8')
          const belowOutcome = await outlineSvgText(setup.subprocess, { path: belowWork }, {
            executable,
            renderTimeoutMs: 30_000,
          })
          const workPath = join(setup.dir, 'outline-cap.svg')
          writeFileSync(workPath, source, 'utf8')
          const outcome = await outlineSvgText(setup.subprocess, { path: workPath }, {
            executable,
            renderTimeoutMs: 30_000,
          })
          const rejectedByCap = !outcome.ok && outcome.error.includes('SVG 过大')
          const belowPassed = belowOutcome.ok
          return {
            correct: rejectedByCap && belowPassed,
            checks: {
              nodes: minimalNodes,
              belowCapNodes: belowNodes,
              belowCapOutlined: belowPassed,
              outlined: outcome.ok,
              rejectedBySvgCap: rejectedByCap,
              ...(outcome.ok ? {} : { error: outcome.error }),
              ...(belowOutcome.ok ? {} : { belowCapError: belowOutcome.error }),
            },
          }
        },
      }
    },
  }
}

/**
 * Build shared raster output checks for Chromium and Inkscape PNG samples.
 * @param target - Written PNG path.
 * @param size - Parsed PNG dimensions, or undefined when absent.
 * @param cssWidthPx - Expected CSS pixel width before scaling.
 * @param cssHeightPx - Expected CSS pixel height before scaling.
 * @returns Correctness and shared check entries.
 */
function rasterOutputChecks(
  target: string,
  size: ReturnType<typeof pngSize>,
  cssWidthPx: number,
  cssHeightPx: number,
): {
  readonly correct: boolean
  readonly checks: {
    readonly dimensionsMatch: boolean
    readonly validPng: boolean
    readonly widthPx: number
    readonly heightPx: number
    readonly cssWidthPx: number
    readonly cssHeightPx: number
    readonly dimensionDeltaPx: number
    readonly scale: number
    readonly outputBytes: number
  }
} {
  const widthPx = size === undefined ? 0 : size.widthPx
  const heightPx = size === undefined ? 0 : size.heightPx
  const dimensionDeltaPx = size === undefined
    ? -1
    : Math.max(
      Math.abs(size.widthPx - cssWidthPx * RASTER_SCALE),
      Math.abs(size.heightPx - cssHeightPx * RASTER_SCALE),
    )
  const dimensionsMatch = size !== undefined && dimensionDeltaPx >= 0 && dimensionDeltaPx <= 1
  return {
    correct: size !== undefined && widthPx > 0 && heightPx > 0 && dimensionsMatch,
    checks: {
      dimensionsMatch,
      validPng: size !== undefined,
      widthPx,
      heightPx,
      cssWidthPx,
      cssHeightPx,
      dimensionDeltaPx,
      scale: RASTER_SCALE,
      outputBytes: existsSync(target) ? statSync(target).size : 0,
    },
  }
}

/**
 * Build a Chromium headless rasterization sample.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function chromiumRasterSample(runs: number): SampleDefinition {
  return {
    id: 'chromium-raster-normal',
    engine: 'chromium',
    scenario: 'rasterization',
    variant: 'comparison',
    runs,
    async create(setup): Promise<SampleRunner> {
      const chrome = requireExecutable(setup.host.chrome, 'Chrome/Chromium')
      const sourcePath = await renderSvgFixture(
        setup.dir,
        'raster-source',
        flowchartDot(FLOWCHART_NORMAL_NODES, setup.host.fontFamily),
      )
      const svg = readText(sourcePath)
      const { widthPx, heightPx } = svgPixelSize(svg)
      return {
        async run(iteration): Promise<SampleOutcome> {
          const target = join(setup.dir, `chrome-${String(iteration)}.png`)
          const result = await runCommand([
            chrome,
            '--headless',
            '--disable-gpu',
            '--hide-scrollbars',
            '--default-background-color=FFFFFF',
            `--force-device-scale-factor=${String(RASTER_SCALE)}`,
            `--window-size=${String(widthPx)},${String(heightPx)}`,
            `--screenshot=${target}`,
            pathToFileURL(sourcePath).href,
          ], setup.dir, 60_000)
          const size = pngSize(target)
          const output = rasterOutputChecks(target, size, widthPx, heightPx)
          return {
            correct: result.status === 0 && output.correct,
            checks: {
              exitStatus: result.status ?? -1,
              ...output.checks,
              ...(result.error === undefined ? {} : { error: result.error }),
            },
          }
        },
      }
    },
  }
}

/**
 * Build an Inkscape PNG export sample on the same SVG input as Chromium.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function inkscapeRasterSample(runs: number): SampleDefinition {
  return {
    id: 'inkscape-raster-normal',
    engine: 'inkscape',
    scenario: 'rasterization',
    variant: 'comparison',
    runs,
    async create(setup): Promise<SampleRunner> {
      const inkscape = requireExecutable(setup.host.inkscape, 'Inkscape')
      const sourcePath = await renderSvgFixture(
        setup.dir,
        'inkscape-raster-source',
        flowchartDot(FLOWCHART_NORMAL_NODES, setup.host.fontFamily),
      )
      const svg = readText(sourcePath)
      const { widthPx, heightPx } = svgPixelSize(svg)
      const dpi = 96 * RASTER_SCALE
      return {
        async run(iteration): Promise<SampleOutcome> {
          const target = join(setup.dir, `ink-${String(iteration)}.png`)
          const outcome = await exportWithInkscape(setup.subprocess, {
            path: sourcePath,
            outcomePath: target,
            format: 'png',
            dpi,
          }, {
            executable: inkscape,
            renderTimeoutMs: 30_000,
          })
          const size = pngSize(target)
          const output = rasterOutputChecks(target, size, widthPx, heightPx)
          return {
            correct: outcome.ok && output.correct,
            checks: {
              exported: outcome.ok,
              ...output.checks,
              dpi,
              ...(outcome.ok ? {} : { error: outcome.error }),
            },
          }
        },
      }
    },
  }
}

/**
 * Build a `render_figures.py` batch sample.
 * @param figureCount - Number of SVG inputs.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function renderFiguresBatchSample(figureCount: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `render-figures-batch-${variant}`,
    engine: 'render-figures',
    scenario: 'multi-figure-raster',
    variant,
    runs,
    async create(setup): Promise<SampleRunner> {
      const python = requireExecutable(setup.host.python, 'Python')
      const chrome = requireExecutable(setup.host.chrome, 'Chrome/Chromium')
      const script = join(setup.host.engineDir, 'render_figures.py')
      const sources: string[] = []
      for (let index = 0; index < figureCount; index += 1) {
        const dot = flowchartDot(FLOWCHART_NORMAL_NODES + index, setup.host.fontFamily)
        const path = await renderSvgFixture(setup.dir, `batch-source-${String(index)}`, dot)
        sources.push(path)
      }
      return {
        async run(iteration): Promise<SampleOutcome> {
          const outDir = join(setup.dir, `batch-out-${String(iteration)}`)
          const result = await runCommand([
            python,
            script,
            ...sources.flatMap(source => ['--svg-file', source]),
            '--out-dir', outDir,
            '--scale', String(RASTER_SCALE),
            '--chrome', chrome,
          ], setup.dir, 120_000)
          let figures: string[] = []
          if (result.status === 0) {
            try {
              const parsed: unknown = JSON.parse(result.stdout)
              if (isRecord(parsed) && Array.isArray(parsed['figures'])) {
                figures = parsed['figures'].filter((entry): entry is string => typeof entry === 'string')
              }
            } catch (error) {
              // Malformed stdout is captured by the exit/check failure below.
              void error
            }
          }
          const outputsValid = figures.length === figureCount && figures.every((path) => {
            const size = pngSize(path)
            return size !== undefined && size.widthPx > 0 && size.heightPx > 0
          })
          return {
            correct: result.status === 0 && outputsValid,
            checks: {
              exitStatus: result.status ?? -1,
              figures: figures.length,
              expectedFigures: figureCount,
              outputsValid,
              scale: RASTER_SCALE,
              ...(result.error === undefined ? {} : { error: result.error }),
            },
          }
        },
      }
    },
  }
}

/**
 * Create a filing content model with the required specification sections.
 * @param figures - Prepared PNG paths.
 * @returns Filing content.
 */
function filingContent(figures: readonly string[]) {
  return {
    abstract: ['本发明公开了一种用于性能验证的装置。'],
    claims: ['1. 一种用于性能验证的装置，其特征在于，包括本体。'],
    specification: [
      { kind: 'h3' as const, text: '技术领域' },
      { kind: 'p' as const, text: '本发明属于机械领域。' },
      { kind: 'h3' as const, text: '背景技术' },
      { kind: 'p' as const, text: '现有装置缺少性能基线。' },
      { kind: 'h3' as const, text: '发明内容' },
      { kind: 'p' as const, text: '本发明提供一种装置。' },
      { kind: 'h3' as const, text: '附图说明' },
      { kind: 'p' as const, text: `${figures.map((_, index) => `图${String(index + 1)}为装置的示意图${String(index + 1)}`).join('；')}。` },
      { kind: 'h3' as const, text: '具体实施方式' },
      { kind: 'p' as const, text: '下面结合附图对本发明作进一步说明。' },
    ],
    figures: [...figures],
    abstractFigureIndex: 0,
  }
}

/**
 * Prepare deterministic PNG figures and shared filing engine options.
 * @param setup - Worker setup.
 * @param count - Figure count.
 * @returns Figure paths and options.
 */
function prepareFilingInputs(
  setup: SampleSetup,
  count: number,
): { readonly figures: string[]; readonly buildOptions: BuildEngineOptions; readonly verifyOptions: VerifyEngineOptions } {
  const figures = Array.from({ length: count }, (_, index) => {
    const path = join(setup.dir, `filing-fig-${String(index + 1)}.png`)
    writeFileSync(path, solidPng(120 + index * 5, 160 - index * 3, 100 + index))
    return path
  })
  const common = {
    subprocess: setup.subprocess,
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    figureEvidenceGate: 'off' as const,
  }
  return {
    figures,
    buildOptions: { ...common, outputRoot: setup.dir, figureScale: RASTER_SCALE, captionGate: 'off' },
    verifyOptions: { ...common, deliveryProfile: 'review' },
  }
}

/**
 * Build a Python filing build sample.
 * @param count - PNG figure count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function pythonBuildSample(count: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `python-build-${variant}`,
    engine: 'python-filing',
    scenario: 'python-build',
    variant,
    runs,
    create(setup): SampleRunner {
      requireExecutable(setup.host.python, 'Python')
      const prepared = prepareFilingInputs(setup, count)
      const content = filingContent(prepared.figures)
      return {
        async run(iteration): Promise<SampleOutcome> {
          const signal = new AbortController().signal
          const built = await buildFiling(
            { content, outputName: `bench-${variant}-${String(iteration)}`, outputDir: setup.dir },
            prepared.buildOptions,
            setup.dir,
            signal,
          )
          const exists = existsSync(built.docxPath)
          const bytes = exists ? statSync(built.docxPath).size : 0
          return {
            correct: exists && bytes > 0 && typeof built.engineVersion === 'string' && built.engineVersion !== '',
            checks: {
              built: exists,
              docxBytes: bytes,
              engineVersion: built.engineVersion ?? 'unreported',
              figures: count,
            },
          }
        },
      }
    },
  }
}

/**
 * Build a Python filing verify sample.
 * @param count - PNG figure count.
 * @param variant - Normal or stress role.
 * @param runs - Measured call count.
 * @returns Sample definition.
 */
function pythonVerifySample(count: number, variant: 'normal' | 'stress', runs: number): SampleDefinition {
  return {
    id: `python-verify-${variant}`,
    engine: 'python-filing',
    scenario: 'python-verify',
    variant,
    runs,
    async create(setup): Promise<SampleRunner> {
      requireExecutable(setup.host.python, 'Python')
      const prepared = prepareFilingInputs(setup, count)
      const built = await buildFiling(
        { content: filingContent(prepared.figures), outputName: `verify-${variant}`, outputDir: setup.dir },
        prepared.buildOptions,
        setup.dir,
        new AbortController().signal,
      )
      return {
        async run(): Promise<SampleOutcome> {
          const result = await verifyFiling(
            { docxPath: built.docxPath },
            prepared.verifyOptions,
            new AbortController().signal,
            setup.dir,
          )
          return {
            correct: result.passed && result.errors.length === 0,
            checks: {
              passed: result.passed,
              errors: result.errors.length,
              figures: count,
            },
          }
        },
      }
    },
  }
}

/**
 * Build the font-estimate accuracy sample against Inkscape's measured ink boxes.
 * @param runs - Measured query count.
 * @returns Sample definition.
 */
function fontMetricAccuracySample(runs: number): SampleDefinition {
  return {
    id: 'font-metrics-accuracy',
    engine: 'font-metrics',
    scenario: 'chinese-wrap-metrics',
    variant: 'accuracy',
    runs,
    create(setup): SampleRunner {
      const inkscape = requireExecutable(setup.host.inkscape, 'Inkscape')
      const svg = fontMetricSvg(setup.host.fontFamily)
      const svgPath = join(setup.dir, 'font-metrics.svg')
      writeFileSync(svgPath, svg, 'utf8')
      const cjkCount = FONT_METRIC_CJK_STRINGS.length
      return {
        async run(): Promise<SampleOutcome> {
          const result = await runCommand([inkscape, svgPath, '--query-all'], setup.dir, 30_000)
          if (result.status !== 0) {
            return {
              correct: false,
              checks: { queried: false, ...(result.error === undefined ? {} : { error: result.error }) },
            }
          }
          const widths = parseInkscapeQueryWidthsMm(result.stdout)
          const errors = FONT_METRIC_STRINGS.map((value, index) => {
            const measured = widths.get(`t${String(index)}`)
            const estimate = textWidthMm(value, FONT_SIZE_MM)
            if (measured === undefined || measured.widthMm <= 0) return undefined
            return { value, estimate, actual: measured.widthMm, relative: (estimate - measured.widthMm) / measured.widthMm }
          })
          const measuredAll = errors.every(entry => entry !== undefined)
          const cjk = errors.slice(0, cjkCount).filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
          const mixed = errors.slice(cjkCount).filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
          const maxAbs = (entries: readonly { relative: number }[]): number =>
            entries.reduce((maximum, entry) => Math.max(maximum, Math.abs(entry.relative)), 0)
          const minSigned = (entries: readonly { relative: number }[]): number =>
            entries.reduce((minimum, entry) => Math.min(minimum, entry.relative), 0)
          const cjkMaxAbs = maxAbs(cjk)
          const cjkMeanAbs = cjk.length === 0
            ? 0
            : cjk.reduce((sum, entry) => sum + Math.abs(entry.relative), 0) / cjk.length
          const mixedMaxAbs = maxAbs(mixed)
          const allMeasured = errors.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
          const worstUnderestimate = Number(minSigned(allMeasured).toFixed(4))
          return {
            correct: measuredAll && cjkMaxAbs <= 0.10,
            checks: {
              queried: true,
              measuredAll,
              strings: FONT_METRIC_STRINGS.length,
              cjkMaxAbsRelativeError: Number(cjkMaxAbs.toFixed(4)),
              cjkMeanAbsRelativeError: Number(cjkMeanAbs.toFixed(4)),
              mixedMaxAbsRelativeError: Number(mixedMaxAbs.toFixed(4)),
              worstUnderestimate,
              fontFamily: setup.host.fontFamily,
            },
          }
        },
      }
    },
  }
}

/** All external engine sample definitions. */
export function externalSamples(): SampleDefinition[] {
  return [
    fontMetricAccuracySample(3),
    inkscapeOutlineSample(FLOWCHART_NORMAL_NODES, 'normal', 5),
    inkscapeOutlineSample(OUTLINE_STRESS_NODES, 'stress', 3),
    inkscapeOutlineCapSample(),
    chromiumRasterSample(3),
    inkscapeRasterSample(3),
    renderFiguresBatchSample(1, 'normal', 3),
    renderFiguresBatchSample(8, 'stress', 3),
    pythonBuildSample(1, 'normal', 5),
    pythonBuildSample(8, 'stress', 5),
    pythonVerifySample(1, 'normal', 5),
    pythonVerifySample(8, 'stress', 5),
  ]
}
