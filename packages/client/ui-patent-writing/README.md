---
description: "Managed patent-writing conversation view: authorized cases, committed projects and documents, PDF materials, read-only content previews, localized error and permission states, and responsive navigation."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-patent-writing

English | [中文](README.zh.md)

## Summary

The browser half of the managed patent-writing workbench. It registers a `patent-writing` entry on the `conversation.view` slot and renders case, project, document, and PDF material navigation with read-only document text and PDF previews. Every read goes through the generated `remote.patentWriting` namespace; the view calls no write or commit method.

## Table of Contents

- [Use this package](#use-this-package)
- [Read-only data and recovery](#read-only-data-and-recovery)
- [Responsive layout and localization](#responsive-layout-and-localization)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open the **Writing workbench** conversation view tab. The view lists authorized managed cases, opens the selected case's committed projects, lists the selected project's committed documents, and reads a selected document's exact committed text. The material list reads bounded PDF materials for the selected case, and selecting one opens its exact committed bytes in a read-only PDF preview.

<a id="read-only-data-and-recovery"></a>
## Read-only data and recovery

The view uses stable case, project, document, material, and revision identities. Changing a case, project, document, or material aborts the previous request and ignores late responses. Remote failures map to separate localized prompts for permission denial, an unadopted case, changed restrictions, waiting content, missing documents or materials, unreadable content, size limits, timeouts, and unavailable services; each failed region keeps a retry action without replacing unrelated loaded data.

<a id="responsive-layout-and-localization"></a>
## Responsive layout and localization

At 768px and wider the three columns show navigation, document content, and the material preview side by side. Narrower viewports show one panel at a time with a tab strip. All copy routes through the `patentWriting` namespace in all eight shipped locales, and long identifiers and document lines wrap without horizontal scrolling.

-----

<a id="composition"></a>
## Composition

The package registers its dictionaries and the `conversation.view` entry (id `patent-writing`, order 41) as Cordis effects. Its inject list requires `slots`, `locale`, `remote`, `remote.patentWriting`, and `uiResponsive`. The shipped Web bundle mounts it beside `ui-patent-workbench`.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser view renders committed writing content for humans and registers no model-facing input.

#### KV Cache effect

None; the view never assembles or sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read-only browsing** — this package lists and reads committed cases, documents, and materials; editing, candidate creation, adoption, export, recovery drafts, snapshots, and index rebuild controls are deferred to later workbench steps.
- **Bounded material preview** — PDF materials are read through the Host byte limit and displayed only in the browser's built-in PDF viewer; there is no separate PDF renderer or markup layer.
- **Single selected project** — documents show one selected project at a time; cross-project document search and comparison are not part of this view.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
