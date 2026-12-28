---
kind: upgrade-guide
description: "Read-only Markdown document previews now block authored remote images unless markdown.allowRemoteImages is enabled."
---

# Markdown document previews block remote images by default

English | [中文](guide.zh.md)

## Change

The `ui-sidebar-documentpreview` Markdown renderer now loads only images rewritten through the authenticated `/api/file` route and inline `data:image/...` images by default. Authored `http://`, `https://`, protocol-relative, and localhost image destinations render as inert alt text instead of creating network requests. Assistant/chat Markdown rendered by `MarkdownText` keeps its existing default that allows authored HTTP(S) images.

## Migration

1. If your deployment needs remote images in document previews, set `markdown.allowRemoteImages: true` on the `ui-sidebar-documentpreview` entry in your profile configuration; the default is `false`.
2. For local images, keep workspace-relative or absolute file paths so the authenticated `/api/file` route rewrites them; inline `data:image/...` images continue to render without remote requests.
3. Confirm by opening a Markdown file with a remote image: without the opt-in no network request is made and the alt text appears; with the opt-in the image loads.
