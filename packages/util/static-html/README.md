---
description: "Browser-safe static HTML document preparation for previews and print popups: strips active content, forms, frames, media, links and external resources, then places a restrictive CSP first in the head."
kind: "package-library"
---

# dsh-util-static-html

English | [中文](README.zh.md)

## Summary

Browser-safe static HTML preparation shared by the Sidebar document preview and the Document Studio browser print fallback. `createStaticHtmlDocument` takes a complete HTML document from a produced file and returns a standalone document with scripts, event handlers, forms, controls, frames, media, links and external resource URLs removed, keeping inline styles and `data:` images. `STATIC_HTML_POLICY` is the CSP written first in `<head>` so the browser renders the result without executing scripts or loading network resources. The package has no Cordis service, plugin entry or runtime state.

## Table of Contents

- [Static document preparation](#static-document-preparation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="static-document-preparation"></a>
## Static document preparation

`createStaticHtmlDocument(source)` runs DOMPurify in whole-document mode with the package's forbidden tags and attributes, reparses the cleaned markup, filters URL-bearing attributes to `data:` resources or local `#` fragments, strips CSS `@import` rules and replaces non-local `url()` resources with `none`, then prepends a CSP `meta` element to `<head>`. `STATIC_HTML_POLICY` allows only inline styles and `data:` styles, fonts, media and images while blocking scripts, connections, frames, forms and base URLs. The implementation lives in [`src/index.ts`](src/index.ts).

The Sidebar static HTML preview and `StudioView.printHtmlDocument` both call `createStaticHtmlDocument`; feature packages must not copy the policy or import another feature package's sanitizer.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **CSS sanitization is textual** — `@import` and non-local `url()` references are removed with regular expressions, while the restrictive CSP is the network boundary for CSS spellings the filter does not recognize.
- **Interactive HTML loses its behavior** — scripts, form controls, frames and external resources are intentionally removed; documents that need scripted layout or remote assets must be exported to PDF before printing.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
