---
kind: upgrade-guide
description: "Browser printing of a produced HTML file now sanitizes the document into static HTML with a restrictive CSP, removing scripts, event handlers, forms, frames, media, links, and external resource URLs."
---

# Browser HTML print sanitizes the document

English | [中文](guide.zh.md)

## Change

Printing a produced HTML file from the Document Studio falls back to a same-origin browser popup when the desktop print bridge is unavailable. The popup previously received the raw file, so a produced document could run scripts with the application origin, submit forms, or load network resources.

The browser fallback now converts the file through the shared `documentStaticHtml` service before writing the popup. Scripts, event handlers, forms and controls, frames, templates, objects, media, animation elements, links, declarative shadow roots, `srcset`, and resource URLs other than `data:` and local fragments are removed. CSS imports and external `url()` references are stripped, including CSS in SVG `style` elements. A `default-src 'none'` CSP that permits only inline styles and `data:` images is placed first in `<head>`. Inline styles and `data:` images remain printable. Sidebar static HTML previews use the same shared policy, so their sanitized content matches the popup.

## Migration

1. Remove `<script>`, event handler attributes, `<form>` elements, frames, and external images, fonts, stylesheets, or CSS `url()` references from HTML files intended for printing; they are dropped from the printed document.
2. Keep printable styling in inline styles and embed images as `data:` URLs.
3. If a document requires scripted layout, remote assets, or user input before printing, render or export it to PDF before printing instead of printing the HTML file through the browser popup.
4. Open a produced HTML file, choose **Print / Export PDF**, and confirm that the popup keeps the expected inline styling and `data:` images with no console errors.
