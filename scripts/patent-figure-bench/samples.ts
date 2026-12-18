/**
 * Sample registry and normal/stress pair definitions for the figure benchmark.
 *
 * @module patent-figure-bench/samples
 */

import type { SampleDefinition } from './sample-types.ts'
import { externalSamples } from './samples-external.ts'
import { figureSamples } from './samples-figures.ts'

/** All sample definitions in report order. */
export const SAMPLE_DEFINITIONS: readonly SampleDefinition[] = [
  ...figureSamples(),
  ...externalSamples(),
]

/** Definition of one normal/stress bottleneck pair. */
export type BottleneckPair = {
  /** Pair identifier. */
  readonly id: string
  /** Engine measured by the pair. */
  readonly engine: string
  /** Normal-variant sample id. */
  readonly normalSample: string
  /** Stress-variant sample id. */
  readonly stressSample: string
  /** Optional note recorded beside the evaluation. */
  readonly note?: string
}

/** Bottleneck pairs evaluated after the measurements complete. */
export const BOTTLENECK_PAIRS: readonly BottleneckPair[] = [
  {
    id: 'large-flowchart-wasm',
    engine: 'graphviz-wasm',
    normalSample: 'graphviz-wasm-dot-normal',
    stressSample: 'graphviz-wasm-dot-stress',
    note: 'Hierarchical dot; the production selector routes DOT over 64,000 characters to CLI.',
  },
  {
    id: 'large-flowchart-cli',
    engine: 'graphviz-cli',
    normalSample: 'graphviz-cli-dot-normal',
    stressSample: 'graphviz-cli-dot-stress',
  },
  {
    id: 'large-flowchart-force-wasm',
    engine: 'graphviz-wasm',
    normalSample: 'graphviz-wasm-fdp-normal',
    stressSample: 'graphviz-wasm-fdp-stress',
    note: 'Force-directed fdp; synchronousDotLimit keeps this path below the 20,000-character cap.',
  },
  {
    id: 'large-flowchart-force-cli',
    engine: 'graphviz-cli',
    normalSample: 'graphviz-cli-fdp-normal',
    stressSample: 'graphviz-cli-fdp-stress',
  },
  {
    id: 'dense-annotations',
    engine: 'figure-checks',
    normalSample: 'render-check-dense-normal',
    stressSample: 'render-check-dense-stress',
  },
  {
    id: 'complex-holes-geometry',
    engine: 'figure-checks',
    normalSample: 'section-geometry-holes-normal',
    stressSample: 'section-geometry-holes-stress',
  },
  {
    id: 'complex-holes-hatch',
    engine: 'figure-checks',
    normalSample: 'section-hatch-holes-normal',
    stressSample: 'section-hatch-holes-stress',
  },
  {
    id: 'complex-holes-layout',
    engine: 'figure-checks',
    normalSample: 'section-layout-holes-normal',
    stressSample: 'section-layout-holes-stress',
  },
  {
    id: 'chinese-wrap',
    engine: 'figure-checks',
    normalSample: 'plot-chinese-wrap-normal',
    stressSample: 'plot-chinese-wrap-stress',
  },
  {
    id: 'large-flowchart-outline',
    engine: 'inkscape',
    normalSample: 'inkscape-outline-normal',
    stressSample: 'inkscape-outline-stress',
  },
  {
    id: 'multi-figure-raster',
    engine: 'render-figures',
    normalSample: 'render-figures-batch-normal',
    stressSample: 'render-figures-batch-stress',
  },
  {
    id: 'python-build',
    engine: 'python-filing',
    normalSample: 'python-build-normal',
    stressSample: 'python-build-stress',
  },
  {
    id: 'python-verify',
    engine: 'python-filing',
    normalSample: 'python-verify-normal',
    stressSample: 'python-verify-stress',
  },
]

/** Definition of one single-component candidate comparison. */
export type ComparisonPair = {
  /** Comparison id. */
  readonly id: string
  /** The one component swapped between baseline and candidate. */
  readonly changedComponent: string
  /** Current implementation sample id. */
  readonly baselineSample: string
  /** Candidate implementation sample id. */
  readonly candidateSample: string
  /** Recorded decision. */
  readonly decision: 'retain-current' | 'adopt-candidate' | 'not-assessed'
  /** Short rationale for the decision. */
  readonly rationale: string
}

/** Candidate comparisons actually executed on this host. */
export const COMPARISON_PAIRS: readonly ComparisonPair[] = [
  {
    id: 'raster-svg-normal',
    changedComponent: 'SVG rasterizer only (Chromium headless vs Inkscape PNG export; same SVG and 3x scale)',
    baselineSample: 'chromium-raster-normal',
    candidateSample: 'inkscape-raster-normal',
    decision: 'retain-current',
    rationale: 'Inkscape is faster on this host, but adopting it would make Inkscape a required install for every SVG filing, it cannot serve the HTML fallback, and the two rasterizers produce different antialiased pixels; Chromium is already required by the filing and document paths.',
  },
]

/** Metadata for candidate swaps that were not compared because the bottleneck did not reproduce. */
export const CANDIDATE_REVIEWS: readonly {
  readonly candidate: string
  readonly bottleneck: string
  readonly reason: string
}[] = [
  {
    candidate: 'spatial-index',
    bottleneck: 'dense-annotations',
    reason: 'Stress render-check latency at the 200-leader/200-outline cap stayed below the 250 ms perceptible-delay floor; adding a spatial index would change a capped pairwise loop with no reproduced user-visible bottleneck.',
  },
  {
    candidate: 'mature-geometry-library',
    bottleneck: 'complex-holes-geometry',
    reason: 'Ring classification and hatch membership stayed below the delay floor at 120–200 holes; pure TypeScript point-in-polygon remains sufficient and no geometry dependency is introduced.',
  },
  {
    candidate: 'actual-font-metrics',
    bottleneck: 'chinese-wrap-metrics',
    reason: 'CJK ink-box error against the host font stayed within the 10% tolerance; SVG drawings declare no font-family, so a font-file metric would be platform-dependent and would not describe the reader that renders the delivered file.',
  },
  {
    candidate: 'independent-rasterization',
    bottleneck: 'multi-figure-raster',
    reason: 'Compared once for the reproduced multi-figure raster bottleneck; see the raster-svg-normal comparison.',
  },
  {
    candidate: 'ocr',
    bottleneck: 'ocr',
    reason: 'No OCR component exists in the current pipeline; analyze_patent_figure sends the image to the configured image-capable model, and no OCR bottleneck was reproduced.',
  },
]

/**
 * Look up one sample definition.
 * @param id - Sample id.
 * @returns Definition, or undefined.
 */
export function sampleById(id: string): SampleDefinition | undefined {
  return SAMPLE_DEFINITIONS.find(sample => sample.id === id)
}
