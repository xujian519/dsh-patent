---
description: "The published figure layout request now carries a required resolved drawing style."
kind: upgrade-guide
---

# Figure layout providers receive a resolved drawing style

English | [中文](guide.zh.md)

## Change

`FigureLayoutRequest` now has a required `style: ResolvedStyle` field. A `FigureLayoutProvider.layout(request)` call receives the resolved drawing style and must read line widths, font sizes, hatch and leader placement from `request.style.style` instead of rendering constants. The type remains exported from `@deepseek-ai/dsh-patent-tools/figure`; new code should import it from `@deepseek-ai/dsh-patent-tools/figure/engine`.

This affects library consumers that construct a `FigureLayoutRequest`, implement `FigureLayoutProvider`, or call `solveFigure` with a hand-built request. `solveGraphvizFigure` keeps an optional `style` parameter and resolves the built-in baseline when it is omitted.

## Migration

1. Add `style` to every `FigureLayoutRequest` you construct. Use `resolveDrawingStyle({ office, typeId })` when no office or case file applies.
2. Replace local width, font, hatch and leader constants in your provider with reads from `request.style.style`.
3. Run your TypeScript build. The compiler reports each missing `style` field; a provider that ignores the new field still compiles and keeps its previous geometry.
