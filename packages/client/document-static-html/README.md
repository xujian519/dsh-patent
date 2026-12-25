---
description: "Browser service that prepares untrusted HTML as inert static documents with a restrictive CSP for previews and printing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-document-static-html

English | [中文](README.zh.md)

## Summary

This browser service prepares complete HTML documents for the Sidebar static preview and the Document Studio browser print fallback. It removes scripts, event handlers, forms, frames, templates, media, links and external resource URLs, strips CSS imports and external `url()` references, and places a restrictive `data:`-only CSP first in the document head while keeping inline styles and `data:` images. Consumers inject `documentStaticHtml` and call `sanitize(source)`.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the client plugin before consumers that inject `documentStaticHtml`. `ctx.documentStaticHtml.sanitize(source)` accepts one complete HTML document as text and returns a standalone static HTML document whose head starts with the CSP policy. It removes active elements, forms and controls, frames, templates, media, animation elements, links, `srcset`, non-`data:` resource attributes, external CSS imports and non-local CSS `url()` resources. Inline styles and `data:` images, fonts and media remain.

```yaml
- id: document-static-html
  name: '@deepseek-ai/dsh-client-document-static-html'
```

The service has no configuration fields. It relies on DOMPurify and the browser's DOMParser and therefore runs only in the client.

-----

<a id="model-experience"></a>
## Model Experience

None, as this service only prepares browser-side static HTML for preview and print consumers and contributes no model input.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **CSS cleanup is textual** — CSS imports and non-local `url()` references are removed with regular expressions, while the restrictive CSP blocks network requests for CSS spellings the filter does not recognize.
- **Interactive HTML loses its behavior** — scripts, form controls, frames, templates and external resources are intentionally removed; documents that need scripted layout or remote assets must be exported to PDF before printing.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
