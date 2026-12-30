---
kind: upgrade-guide
description: "Sidebar DOCX previews now render with the vendored VibeOffice (Quire) engine by default instead of the Office preview."
---

# DOCX previews default to VibeOffice

English | [中文](guide.zh.md)

## Change

Opening a `.docx` file in the sidebar document preview now renders it with the vendored VibeOffice (Quire) read-only engine by default instead of the existing Office preview (Desktop native LibreOfficeKit view or the Web PDF conversion). Quire's page layout follows Word/WPS pagination more closely, but the preview is read-only with no edit, save, open, or print entry, does not report missing fonts, and substitutes fonts through a fixed stack (for example 楷体 and 仿宋 fall back to Songti SC on macOS). The renderer selector still lists "Office document" as a fallback, and page counts can differ between the two renderers. `.pptx`, `.xlsx`, and `.doc` files are unchanged. See [the preview README](../../../../packages/client/ui-sidebar-documentpreview/README.md) for configuration and limits.

## Migration

No action is required to use the new default. To keep the previous Office preview for every `.docx`, set `vibeOfficePreview.enabled` to `false` in the profile's `cordis.patch.yml` (or select "Office document" in the preview's renderer selector for one file):

```yaml
- id: ui-sidebar-documentpreview
  config:
    vibeOfficePreview:
      enabled: false
```

An override replaces the whole `config` of that row; if the profile already sets other `ui-sidebar-documentpreview` keys such as `office` or `excel`, keep them in the same `config` block. Optionally set `vibeOfficePreview.timeoutMs` (default `60000`) to change how long one render may wait before the retryable failure view. Confirm the change by reopening a `.docx`: the preview header shows "Office document" and no longer loads the VibeOffice iframe.
