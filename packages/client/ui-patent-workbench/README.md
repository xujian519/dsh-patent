---
description: "Patent figure workbench conversation view: case list, PDIR-S parts and relations tree, shared immutable original/abstract/reduced previews, four-state checks, located issues with specification text, restricted annotation editing with re-approval, side-by-side old-version readback, responsive panels, and localized copy."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-workbench

English | [中文](README.zh.md)

## Summary

The browser half of the patent figure workbench. It registers a `patent-workbench` entry on the `conversation.view` slot and renders three columns: case/project/figure navigation with the PDIR-S component tree, the selected immutable figure version with original, abstract, and reduced previews, and checks with located issues, specification text, capability limits, and opt-in restricted editing. Every read and write goes through the generated `remote.patentWorkbench` namespace; editing appears only when the Host reports the `restricted-edit` capability.

## Table of Contents

- [Use this package](#use-this-package)
- [Stable identity and recovery](#stable-identity-and-recovery)
- [Bidirectional location](#bidirectional-location)
- [Restricted editing and re-approval](#restricted-editing-and-re-approval)
- [Responsive layout and localization](#responsive-layout-and-localization)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open the **Figure workbench** conversation view tab. The view lists compatible cases and committed managed projects from the Host, loads the selected case or project summary and figure versions, and renders the current or selected historical snapshot. Choosing a case does not select a project automatically; the user must choose a project explicitly before project-only data loads. For each figure it shows the delivered SVG from its immutable artifact, checks in four states, capability rows with unavailable reasons, and the issue list. A media payload is rendered only when its artifact ref, artifact digest, and SVG digest match the loaded snapshot; mismatches show the localized version-mismatch error.

The original, abstract, and reduced modes all render the same SVG bytes for the selected immutable version. The reduced mode is labeled as a visual aid, not a B3 formal reduced-copy review, and the abstract mode states when the selected figure is not the designated abstract figure and offers to open it.

<a id="stable-identity-and-recovery"></a>
## Stable identity and recovery

The view treats `CaseSummary.caseId` as an opaque stable identity. In managed mode the Host supplies the case `MatterId`; in legacy mode the same field carries the legacy case key only for compatibility. Figures are keyed by `figureId`, and immutable versions by `artifactRef`, `artifactDigest`, `svgSha256`, and the semantic digest. Pending loads and revision commands include the full `ProjectRef` when present, together with figure and immutable version identities, in their cache and reset keys. Changing a case, project, figure, or version aborts the old request and ignores a late response even when two cases or projects reuse a project id, display title, or figure number.

Remote failures preserve `WorkbenchError.details`. Managed causes such as `CONTENT_WAITING`, `CASE_NOT_ADOPTED`, denied authorization, an unavailable `patentCase` service, an unsupported format, or an unadapted tool map to separate localized prompts that tell the user what to wait for, check, or update before retrying. Narrow-screen panels, cancellation, and retry keep their existing behavior.

-----

<a id="bidirectional-location"></a>
## Bidirectional location

Selecting an issue highlights its millimetre region over the SVG, selects its PDIR component when present, and shows the resolved specification paragraph citation and text from `readSpecificationParagraph`. Selecting a component in the PDIR tree highlights its region from PDIR-G and selects its first related issue. Issues without a region locate to the figure number; duplicate figure numbers, deleted components, and unresolvable specification references display explicit reasons instead of guessed locations or citations.

-----

<a id="restricted-editing-and-re-approval"></a>
## Restricted editing and re-approval

When the `restricted-edit` capability is available, the right column adds controls to move a numeral or adjust its leader anchor, move by millimetre position, rename a part or view, and remove a numeral group. Each action sends one versioned patch bound to the selected snapshot's artifact ref, artifact digest, and SVG digest. A successful patch refreshes the current version, displays the awaiting-approval badge and digest, and automatically opens the previous version in the side-by-side comparison select. While a revision awaits approval, the panel shows the pending banner and a re-approve action; approval calls `approveRevision` with the pending artifact identity and semantic digest on the shared compatibility path, or `approveProjectRevision` with the selected `ProjectRef` on a project; project patches likewise use `applyProjectAnnotationPatch`. Stale or conflicting results show localized errors and refresh the current snapshot without masking the failure. Narrow viewports keep the edit panel reachable inside the issues tab.

-----

<a id="responsive-layout-and-localization"></a>
## Responsive layout and localization

At 768px and wider the three columns render side by side. Narrower viewports render one panel at a time with a tab strip, keeping project choice, the figure preview, issue details, and edit controls reachable without overlap. The view offers 50%–200% zoom inside the figure canvas while keeping the page free of horizontal scroll, wraps long Chinese names, and routes all copy through the `patentWorkbench` namespace in all eight shipped locales. Loading, empty, and error states are localized; network, API, timeout, missing-case, missing-figure, corrupt-artifact, and version-mismatch failures never render as passing checks.

-----

<a id="composition"></a>
## Composition

The package registers its dictionaries and the `conversation.view` entry (id `patent-workbench`, order 40) as Cordis effects. Its inject list requires `slots`, `locale`, `remote`, `remote.patentWorkbench`, and `uiResponsive`. The shipped Web bundle carries this row disabled; a profile patch can set `disabled: false` to mount it beside `ui-patent-teams`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser view renders immutable figure evidence for humans and registers no model-facing input.

#### KV Cache effect

None; the view never assembles or sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Constrained editing only** — the tab supports restricted annotation patches and semantic re-approval; CAD geometry editing, free SVG editing, delivery approval, and native XML output are out of scope.
- **Narrow revisions cannot be approved for delivery** — narrow-mode edits remain shadow revisions with localized rejection feedback.
- **Preview-only reductions** — the reduced preview is a visual aid; B3 reduced-copy review, B4 finished-document review, and D4 coverage matrix remain unavailable and are displayed as such.
- **Evidence grading** — without Host approval verification configuration, semantic evidence support displays as `not_assessed`.
- **Comparison scope** — the side-by-side comparison reads historical immutable versions visually; it does not produce a field-level diff.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
