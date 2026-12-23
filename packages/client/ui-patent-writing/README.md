---
description: "Managed patent-writing conversation view: case navigation, committed document editing, deterministic analysis, staged candidates, snapshots, export, DOCX extraction, PDF previews, recovery drafts, and localized states."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-writing

English | [中文](README.zh.md)

## Summary

The browser half of the managed patent-writing workbench. It registers a `patent-writing` entry on the `conversation.view` slot and renders case, project, document, and filterable PDF material navigation with a committed-text editor, analysis locator, candidate adoption, exact revision comparison, version and snapshot history, export, DOCX extraction, and read-only PDF previews. Every read and write reaches the Host through the generated `remote.patentWriting` namespace; the view never accesses SQLite, files, or case directories directly.

## Table of Contents

- [Use this package](#use-this-package)
- [Committed data, editing, and recovery](#read-only-data-and-recovery)
- [Responsive layout and localization](#responsive-layout-and-localization)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open the **Writing workbench** conversation view tab. The view lists authorized managed cases, opens the selected case's committed projects, lists the selected project's committed documents, and reads a selected document's exact committed text. Editing opens a plain-text editor with find controls, section and claim location from deterministic analysis, debounced local recovery drafts, and create, save, rename, version-restore, or snapshot-restore candidates. Adoption requires explicit confirmation before it commits and materializes the readable file. History lists committed versions and named snapshots, and version comparison reads any two committed revisions side by side while reporting whether their text matches. Materials can be filtered by file name or relative path. Export writes a new workspace text or Markdown file, and DOCX extraction shows projected text with recoverable problems. Selecting a PDF material opens its exact committed bytes in a read-only preview.

<a id="read-only-data-and-recovery"></a>
## Committed data, editing, and recovery

The view uses stable case, project, document, material, and revision identities. Changing a case, project, document, or material aborts the previous request and ignores late responses. Remote failures map to separate localized prompts for permission denial, an unadopted case, changed restrictions, waiting content, missing documents or materials, unreadable content, size limits, timeouts, and unavailable services; each failed region keeps a retry action without replacing unrelated loaded data. Staged writes reuse their operation identity when an unchanged request is retried. Recovery drafts are scoped to the document revision and a persisted per-document editor instance, so a reopened window recovers the latest draft for that revision in the same browser profile. Loading or discarding a draft never replaces committed content until a candidate is adopted.

<a id="responsive-layout-and-localization"></a>
## Responsive layout and localization

At 768px and wider the three columns show navigation, document tools, and the material preview side by side, with pointer- and keyboard-resizable pane dividers whose bounds preserve usable document-pane width. Narrower viewports show one panel at a time with a tab strip. All copy routes through the `patentWriting` namespace in all eight shipped locales, and long identifiers and document lines wrap without horizontal scrolling.

-----

<a id="composition"></a>
## Composition

The package registers its dictionaries and the `conversation.view` entry (id `patent-writing`, order 41) as Cordis effects. Its inject list requires `slots`, `locale`, `remote`, `remote.patentWriting`, and `uiResponsive`. The shipped Web bundle carries this row disabled; a profile patch can set `disabled: false` to mount it beside `ui-patent-workbench`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser view renders and edits writing workbench content for humans and registers no model-facing input.

#### KV Cache effect

None; the view never assembles or sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Plain-text editor** — the editor edits exact UTF-8 document text without rich-text formatting or inline tracked changes.
- **Shared recovery identity per revision** — windows in the same browser profile that open the same document revision share one persisted recovery-draft identity; independent revisions keep separate identities.
- **View-local candidate tracking** — staged candidates live in the active selection until adopted or dismissed; the Host offers no candidate listing endpoint.
- **Bounded material preview** — PDF materials are read through the Host byte limit and displayed only in the browser's built-in PDF viewer; there is no separate PDF renderer or markup layer.
- **Single selected project** — documents show one selected project at a time; cross-project document search and comparison are not part of this view.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
