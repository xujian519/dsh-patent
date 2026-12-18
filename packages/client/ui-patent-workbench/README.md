---
description: "Read-only patent figure workbench conversation view: case list, PDIR-S parts and relations tree, immutable original/abstract/reduced previews with shared SVG bytes, four-state checks, located issues with specification text, responsive panels, and localized copy."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-workbench

English | [中文](README.zh.md)

## Summary

The browser half of the read-only patent figure workbench. It registers a `patent-workbench` entry on the `conversation.view` slot and renders three columns: case/figure navigation with the PDIR-S component tree, the selected immutable figure version with original, abstract, and reduced previews, and checks with located issues, specification text, and capability limits. Every read goes through the generated `remote.patentWorkbench` namespace; the view calls no write command.

## Table of Contents

- [Use this package](#use-this-package)
- [Bidirectional location](#bidirectional-location)
- [Responsive layout and localization](#responsive-layout-and-localization)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open the **Figure workbench** conversation view tab. The view lists cases from the Host, loads the selected case summary and figure versions, and renders the current or selected historical snapshot. For each figure it shows the delivered SVG from its immutable artifact, checks in four states, capability rows with unavailable reasons, and the issue list. A media payload is rendered only when its artifact ref, artifact digest, and SVG digest match the loaded snapshot; mismatches show the localized version-mismatch error.

The original, abstract, and reduced modes all render the same SVG bytes for the selected immutable version. The reduced mode is labeled as a visual aid, not a B3 formal reduced-copy review, and the abstract mode states when the selected figure is not the designated abstract figure and offers to open it.

-----

<a id="bidirectional-location"></a>
## Bidirectional location

Selecting an issue highlights its millimetre region over the SVG, selects its PDIR component when present, and shows the resolved specification paragraph citation and text from `readSpecificationParagraph`. Selecting a component in the PDIR tree highlights its region from PDIR-G and selects its first related issue. Issues without a region locate to the figure number; duplicate figure numbers, deleted components, and unresolvable specification references display explicit reasons instead of guessed locations or citations.

-----

<a id="responsive-layout-and-localization"></a>
## Responsive layout and localization

At 768px and wider the three columns render side by side. Narrower viewports render one panel at a time with a tab strip, keeping the figure preview and issue details reachable without overlap. The view offers 50%–200% zoom inside the figure canvas while keeping the page free of horizontal scroll, wraps long Chinese names, and routes all copy through the `patentWorkbench` namespace in all eight shipped locales. Loading, empty, and error states are localized; network, API, timeout, missing-case, missing-figure, corrupt-artifact, and version-mismatch failures never render as passing checks.

-----

<a id="composition"></a>
## Composition

The package registers its dictionaries and the `conversation.view` entry (id `patent-workbench`, order 40) as Cordis effects. Its inject list requires `slots`, `locale`, `remote`, `remote.patentWorkbench`, and `uiResponsive`. The shipped Web bundle mounts it beside `ui-patent-teams`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser view renders immutable figure evidence for humans and registers no model-facing input.

#### KV Cache effect

None; the view never assembles or sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only** — the tab offers no annotation edit, SVG editing, or write command; restricted editing belongs to W2.
- **Preview-only reductions** — the reduced preview is a visual aid; B3 reduced-copy review, B4 finished-document review, and D4 coverage matrix remain unavailable and are displayed as such.
- **Evidence grading** — without Host approval verification, semantic evidence support displays as `not_assessed`.
- **Historical reads** — historical versions are selectable by immutable artifact ref; there is no side-by-side diff view yet.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
