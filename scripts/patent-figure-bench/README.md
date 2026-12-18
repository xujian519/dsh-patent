# Patent figure engine benchmark

English | [中文](README.zh.md)

`run.ts` measures the patent figure engines against reproducible synthetic normal and stress samples: Graphviz WASM and CLI, Inkscape text-to-path and PNG export, Chromium headless rasterization, `render_figures.py` batches, Python filing build/verify, and the TypeScript render-check, section-hole and Chinese wrapping paths. It records correctness, nearest-rank P95 latency, peak memory, package size, license, platform support, and the configured fallback for each engine.

The recorded decision and comparison data live in the [patent figure engine bottleneck validation note](../../.agents/notes/implemented/architecture/2026-12-19-patent-figure-engine-bottleneck-validation.md). No product dependency was added for that decision.

## Running

```sh
pnpm exec tsx scripts/patent-figure-bench/run.ts --out .dsh-work/patent-figure-bench/report.json
```

`--format json` prints the report as JSON; the default prints Markdown. `--only <csv>` filters samples by sample-id substring, and `--runs <n>` overrides call counts for diagnostics only. Do not report numbers from `--runs`, because the default counts match the recorded baseline.

Each sample runs in a fresh Node worker with a private temporary directory. On POSIX hosts the parent polls the worker's process tree with `ps` for peak RSS and keeps the larger of that sample and the worker's own `process.resourceUsage().maxRSS`; Windows falls back to the worker value. P95 uses nearest rank over all measured calls. In-process TypeScript samples run one unmeasured warm-up call (recorded as `warmupMs`) before the measured loop; subprocess samples keep their real per-call startup cost.

## Samples

| Scenario | Normal sample | Stress sample | What is measured |
| --- | --- | --- | --- |
| Large hierarchical flowchart | 20 nodes | 1000 nodes | Graphviz WASM and CLI SVG rendering through `buildFlowchartDOT` |
| Force-directed flowchart | 20 nodes | 200 nodes | Graphviz WASM and CLI `fdp` rendering and the synchronous-dot limit |
| Dense annotations | 20 leaders/labels/outlines | 200 leaders/labels/outlines (the checker cap) | `checkFigureRendering` leader-crossing and clearance checks |
| Complex holes | 20 holes | 200 rings for classification; 120 holes for hatch validation and layout | `parseSectionGeometry`, `readHatchGeometry`, `buildSectionDiagram`, and render review |
| Chinese wrapping | 6 short legend entries | 40 long legend entries | Plot legend wrapping with `textWidthMm` |
| Font metrics accuracy | 20 CJK and mixed strings | — | Estimated widths against Inkscape ink boxes |
| Inkscape text-to-path | 20 nodes | 150 nodes | `outlineSvgText`, including the 2,000,000-byte SVG output cap |
| Rasterization | 20-node SVG at 3x | — | Chromium screenshot vs Inkscape PNG export as a single-component comparison |
| Multi-figure raster | 1 SVG | 8 SVGs | `render_figures.py` batch at scale 3 |
| Python filing | 1 PNG figure | 8 PNG figures | `buildFiling` and standalone `verifyFiling` |

## Decision rule

A normal/stress pair counts as a reproduced bottleneck only when the stress P95 is at least 250 ms and at least three times the normal P95. Candidate swaps are compared only for reproduced bottlenecks, one changed component at a time; the raster comparison swaps only the SVG rasterizer while keeping the same SVG and 3x target scale. When no clear benefit survives installation cost, platform support, fallback behavior, and output compatibility, the current implementation stays and no dependency is added.

## Recorded environment

The latest recorded run used macOS arm64 with Node v24.22.3, Graphviz 16.1.0, Inkscape 1.4.4, Google Chrome 159, and Python 3.12 with python-docx, lxml, and Pillow. The [decision note](../../.agents/notes/implemented/architecture/2026-12-19-patent-figure-engine-bottleneck-validation.md) lists the measured numbers, licenses, platforms, fallbacks, and limitations.

## Known limits

- Inputs are synthetic fixed constants, not real case files; the benchmark covers engine cost and deterministic checks, not legal correctness or visual approval.
- FreeCAD projection is not measured here because the complex-hole samples exercise the pure TypeScript geometry, hatch validation, layout, and render-review paths; real FreeCAD rendering remains in the dedicated CI lane.
- The process-tree peak is a sum of per-process RSS samples, so shared pages in a multi-process browser can inflate the reported Chromium peak.
