# Agent Note: Publish the patent figure engine behind a subpath export

Status: implemented

English | [中文](2026-11-29-patent-tools-figure-subpath.zh.md)

## Problem

`@deepseek-ai/dsh-patent-tools` published one entry point for three layers: the Cordis plugin, 40 model-facing tool factories, the workflow atoms, and the figure engine. The figure engine alone is about 15,000 lines under `src/figure/`: renderers and probes for FreeCAD, Graphviz, Inkscape, and viz WASM, the figure index store, render checks, cross-figure consistency and coverage checks, section-source expansion, and the two-step analysis engine. No package outside `patent-tools` imports the engine, yet every consumer that needed one renderer imported the same entry that mounts the tool registry plugin. The root entry also made the boundary invisible: tool shells, engine helpers, and atoms appeared side by side in one list, and the 44 engine values were 43 of the 1,300 legacy exports the plugin-entry gate had to tolerate.

The ownership question behind TD-PAT-004 is whether the figure engine should become its own package. That decision changes the publish order, dependency declarations, and the CLI mount, and it has no consumer outside this package today.

## Decision

The package publishes two entry points. `@deepseek-ai/dsh-patent-tools` keeps the Cordis plugin, the tool factories, and the atoms. `@deepseek-ai/dsh-patent-tools/figure` publishes the existing figure-engine surface: 44 value exports and 45 type exports, unchanged in name and signature. The root entry no longer re-exports any of them.

The bundle keeps one `lib/figure.js` entry and moves modules shared with the plugin entry into `lib/shared-*.js`. `package.json` declares the subpath with `types: ./lib/types/figure/index.d.ts` and `default: ./lib/figure.js`; the artifact gate learns both the entry and the shared chunk so a missing file fails publication rather than a consumer import.

The engine barrel is `src/figure/index.ts`. It only re-exports, so it adds no executable behavior and needs no coverage exemption.

A package split stays deferred. The triggers for revisiting it are: a consumer outside the patent packages imports the subpath; the figure engine needs a release cadence or dependency set that the tool registry must not inherit; or the shared chunk becomes larger than the two entries it serves.

## Alternatives considered

**Split `patent-tools` into a figure package and a tools package now.** Rejected for this change: the split rewrites the publish order, the `apps/cli` mount, and the dependency declarations, while the only consumer today is the same package. A subpath produces the ownership signal and the import boundary without carrying that release risk.

**Keep the root re-exports and add the subpath beside them.** Rejected: two import paths to one symbol leave the root entry as the default and the subpath as an optional alias. Consumers cannot rely on the boundary, and the plugin-entry baseline keeps tolerating the engine exports.

**Move the figure tool factories into the subpath too.** Rejected: the factories are model-facing tools registered by the plugin entry. Putting their schemas behind a library subpath would separate a tool from the plugin that mounts it and would give library consumers a second way to register a subset of tools.

**Keep the single entry and rely on folder structure inside the package.** Rejected: this is the state the issue records. Internal folders are invisible to consumers and to the plugin-entry gate.

## Consequences

Library consumers that imported a figure symbol from the root entry must change the import to `@deepseek-ai/dsh-patent-tools/figure`. The upgrade guide names the moved symbols and the confirmation step. In-repository consumers were limited to two tests, which now import the subpath.

The root entry shrinks by 43 plugin-entry baseline entries and 45 type exports. The baseline file records the remaining 114 names; the gate rejects both a stale listed name and a new root export. That baseline covers Loader plugin entries; the `./figure` subpath has no per-name baseline, so later changes there are governed by the upgrade guide and the consumers rather than by this gate.

The published package gains one runtime entry, one declaration tree, and a hashed shared chunk. The figure entry is 2.3 kB because its modules live in the shared chunk; the shared chunk is 339 kB and is also loaded by the plugin entry. The package still ships `src`, so a consumer editor can resolve the declarations into the implementation.

`src/figure/index.ts` is a re-export barrel. Its coverage follows from the modules it forwards; the barrel itself has no branches to miss.

The engine remains owned by `patent-tools`. A future split starts from the subpath boundary and needs the triggers above, not a new audit of the module list.
