# Agent Note: Patent figure engine bottleneck validation

Status: implemented

English | [中文](2026-12-19-patent-figure-engine-bottleneck-validation.zh.md)

## Problem

The patent figure pipeline relies on Graphviz WASM and CLI, Inkscape, Chromium, and the Python filing engine. Before replacing any engine with a spatial index, geometry library, font metrics, rasterizer, or OCR, the pipeline needs reproducible normal and stress samples that show whether a real bottleneck exists, how large it is, what each engine costs to install, and how the pipeline falls back when an engine is unavailable.

## Decision

Keep all current engines and introduce no new dependency. The reproducible benchmark lives in [scripts/patent-figure-bench](../../../../scripts/patent-figure-bench/README.md): it measures correctness, nearest-rank P95 latency, peak memory, package and installation size, licenses, platform support, and existing fallbacks on synthetic normal and stress samples. A pair counts as a reproduced bottleneck only when the stress P95 is at least 250 ms and at least three times the normal P95; candidate swaps are compared only for reproduced bottlenecks, one changed component at a time.

### Measured environment and engine costs

Recorded on 2026-12-19 on macOS arm64 (release 27.3.0) with Node v24.22.3, PingFang SC, Graphviz 16.1.0, Inkscape 1.4.4, Google Chrome 159.0.8154.59, and Python 3.12.14.

| Engine | Version | License | Platforms | Measured size | Fallback |
| --- | --- | --- | --- | ---: | --- |
| Graphviz WASM (`@viz-js/viz`) | 3.31.0 | MIT | macOS, Linux, Windows | 4.8 MiB | Switch `figureRenderer` to `cli`; png/pdf and oversized DOT already route to CLI. |
| Graphviz dot CLI | 16.1.0 | EPL-2.0 | macOS, Linux, Windows | 8.2 MiB | WASM renders SVG; install dot or set `graphvizExecutable` / `DSH_GRAPHVIZ_DOT` for CLI formats. |
| Inkscape CLI | 1.4.4 | GPL-3.0-or-later | macOS, Linux, Windows | 644.6 MiB (macOS app) | Disable `figureTextToPath`; png/pdf export falls back to the direct renderer with a warning. |
| Chromium / Google Chrome | 159.0.8154.59 | BSD-3-Clause (Chromium); Google Chrome terms for the Google build | macOS, Linux, Windows | 1438.6 MiB | Set `chromePath`; SVG path needs Chrome only, while HTML fallback also needs pymupdf. |
| Python filing engine | Python 3.12.14 | PSF-2.0 (Python); MIT (python-docx); BSD-3-Clause (lxml); MIT-CMU (Pillow); AGPL-3.0 or commercial (pymupdf, HTML fallback only) | macOS, Linux, Windows | 34.2 MiB (docx 2.2, lxml 19.0, Pillow 13.1) | Set `pythonPath` / `DSH_PYTHON_PATH` or install the packaged runtime at `DSH_PRIMARY_RUNTIME`. |

### Bottleneck results

| Scenario | Normal sample | Stress sample | Normal P95 | Stress P95 | Peak memory | Result |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Large flowchart, Graphviz WASM dot | 20 nodes | 1000 nodes | 1.66 ms | 33.0 ms | 173.5 MiB | Not reproduced; DOT 92,907 chars routes to CLI in production. |
| Large flowchart, Graphviz CLI dot | 20 nodes | 1000 nodes | 109 ms | 124 ms | 165.0 MiB | Not reproduced. |
| Force-directed flowchart, Graphviz WASM fdp | 20 nodes | 200 nodes | 4.75 ms | 791 ms | 145.1 MiB | Reproduced (166.5x); existing 20,000-char force-directed cap bounds the synchronous call. |
| Force-directed flowchart, Graphviz CLI fdp | 20 nodes | 200 nodes | 103 ms | 461 ms | 147.3 MiB | Reproduced (4.47x) but CLI stays inside its subprocess deadline. |
| Dense annotations, render-check | 20 each | 200 each (cap) | 3.01 ms | 107 ms | 162.2 MiB | Not reproduced; below the 250 ms floor. |
| Complex holes, ring classification | 20 holes | 200 holes | 0.31 ms | 9.72 ms | 129.7 MiB | Not reproduced. |
| Complex holes, hatch validation | 20 holes | 120 holes | 0.42 ms | 1.01 ms | 121.9 MiB | Not reproduced. |
| Complex holes, section layout and review | 20 holes | 120 holes | 4.45 ms | 10.3 ms | 171.7 MiB | Not reproduced. |
| Chinese legend wrapping | 6 entries | 40 entries | 0.20 ms | 1.57 ms | 120.7 MiB | Not reproduced; below the 250 ms floor. |
| Inkscape text-to-path | 20 nodes | 150 nodes | 563 ms | 1125 ms | 458.0 MiB | Stress fails the 2,000,000-byte SVG output cap; 62 nodes is the smallest failing sample on this host (61 nodes passes at 1,992,625 bytes; the 62-node counterexample sample takes 696 ms). |
| Multi-figure raster, `render_figures.py` | 1 SVG | 8 SVGs | 926 ms | 6948 ms | 1686.0 MiB | Reproduced (7.51x). |
| Python filing build | 1 PNG | 8 PNGs | 206 ms | 211 ms | 197.6 MiB | Not reproduced. |
| Python filing verify | 1 PNG | 8 PNGs | 79.0 ms | 82.6 ms | 170.2 MiB | Not reproduced. |

Chinese width estimates against Inkscape ink boxes stayed within 4.28% maximum and 1.92% mean absolute error for CJK strings. Mixed Latin and punctuation strings showed up to 16.57% underestimation and a 4.8x overestimate for the narrow `i` glyph; the estimate errs wider for most labels, and a 20-string Inkscape query itself costs 479 ms P95.

### Single-component rasterization comparison

For the reproduced multi-figure raster bottleneck, only the SVG rasterizer changed: the same 20-node SVG and 3x target scale were rendered by Chromium headless and by Inkscape PNG export. Chromium took 1572 ms P95 (1495 MiB peak, 1449x6744 px); Inkscape took 668 ms P95 (280 MiB peak, 1448x6744 px), 57.5% lower latency with both outputs correct.

The current rasterizer stays. Adopting Inkscape would make a 645 MiB GPL-3.0 application a hard requirement for every SVG filing, it cannot serve the HTML fallback that needs pymupdf (AGPL-3.0 or commercial), the two rasterizers produce different antialiased pixels that would need golden revalidation, and Chromium is already required by the filing and document paths. Chromium's 1.5 GiB process-tree peak is an upper bound because shared browser pages are counted in each process RSS.

### Retained behavior and limits

Text-to-path on flowcharts larger than 61 nodes currently fails the SVG output size check after Inkscape finishes; the fallback is `figureTextToPath=false` or splitting the figure, and the 2,000,000-byte cap remains unchanged. Graphviz keeps its existing synchronous DOT limits because the force-directed 200-node sample reproduces the event-loop risk. The Python filing build and verify paths stay fast at 8 figures. `analyze_patent_figure` keeps its configured image-capable model route and no OCR dependency is added.

## Alternatives considered

**Spatial index for dense annotations.** Rejected because the 200-leader/200-outline cap measured 107 ms P95, below the 250 ms floor; the checker already degrades to `not-measured` above the cap. A spatial index would add complexity without a reproduced user-visible delay.

**Mature geometry library for complex holes.** Rejected because ring classification with 200 holes measured 9.72 ms P95 and section layout with 120 holes measured 10.3 ms P95; pure TypeScript point-in-polygon is sufficient and avoids a new geometry dependency.

**Actual font metrics for Chinese widths.** Rejected because CJK ink-box error stayed at 4.28% maximum and 1.92% mean against the host font, while SVG drawings declare no `font-family`; a font-file metric would depend on the machine and still not describe the reader that renders the delivered file. A full Inkscape query costs 479 ms per 20-string batch, and the current estimate overestimates most labels instead of risking false passes.

**Inkscape as the production rasterizer.** Rejected after the single-component comparison: although 57.5% lower latency per figure on this host with lower peak memory, it adds a hard 645 MiB dependency to every SVG filing, cannot serve the HTML fallback, and changes rendered pixels.

**OCR for figure text extraction.** Rejected because the pipeline has no OCR component and no reproduced OCR bottleneck; `analyze_patent_figure` uses the configured image-capable model route, and adding OCR would introduce a new dependency and a second text-recognition result to reconcile.

**Changing the Graphviz synchronous DOT limits.** Rejected because hierarchical WASM was fast (33.0 ms at 1000 nodes), but the force-directed 200-node sample took 791 ms at only 12,918 DOT characters; raising the 20,000-character force-directed cap would let a single synchronous call block the event loop longer without removing the CLI fallback.

## Consequences

- No new package or external engine dependency is added; existing fallbacks and limits remain the supported behavior.
- The benchmark records installation size and license for every retained engine, and its normal/stress fixtures are deterministic so future engine changes can be remeasured against the same samples.
- The 62-node text-to-path cap is now an explicit measured limit; a future change to the SVG byte cap or glyph outlining needs a new benchmark run rather than an unmeasured adjustment.
- The benchmark runs on demand through `pnpm exec tsx scripts/patent-figure-bench/run.ts` and is not part of the default CI gates; unit tests cover statistics, report assembly, and fixture validity without requiring installed engines.
- Windows lacks the POSIX `ps` process-tree poll, so its peak memory falls back to the worker-reported RSS.
