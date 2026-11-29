---
kind: upgrade-guide
description: "The patent figure engine moves from the patent-tools root entry to the @deepseek-ai/dsh-patent-tools/figure subpath."
---

# The patent figure engine moves to the `./figure` subpath

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-tools` no longer re-exports the figure engine from its root entry. The 44 value exports (renderers and probes for FreeCAD, Graphviz, Inkscape, and viz WASM; the figure index store; render checks; cross-figure consistency and coverage checks; section-source expansion; the two-step analysis engine) and 45 type exports now live at `@deepseek-ai/dsh-patent-tools/figure`.

The root entry keeps the Cordis plugin, the model-facing tool factories, and the workflow atoms. Imports of non-figure symbols are unchanged. Affected are library consumers that imported a figure renderer, checker, index store, or its types from `@deepseek-ai/dsh-patent-tools`.

## Migration

1. Change each figure import to the subpath. For example:

   ```ts ignore-check
   // before
   import { checkFigureRendering, pickRenderer } from '@deepseek-ai/dsh-patent-tools'
   ```

   ```ts
   // after
   import { checkFigureRendering, pickRenderer } from '@deepseek-ai/dsh-patent-tools/figure'
   ```

2. Keep tool factories such as `createGeneratePatentFigureTool` on the root entry; they are model-facing tools, not part of the engine.
3. Confirm the migration by importing the subpath and calling one engine function, then checking that the old root import no longer resolves:

   ```sh
   node --input-type=module -e "import('@deepseek-ai/dsh-patent-tools/figure').then(m => console.log(typeof m.checkFigureRendering))"
   ```

   The command prints `function`. A build that still imports a figure symbol from the root entry fails with an export error.
