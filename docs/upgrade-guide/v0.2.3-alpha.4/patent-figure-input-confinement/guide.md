---
description: "Figure tools confine the analyzed image, the case id and the evidence source paths to their declared roots."
kind: upgrade-guide
---

# Figure inputs stay inside their declared roots

English | [中文](guide.zh.md)

## Change

`analyze_patent_figure.image_path` is now resolved against the deployment workspace root (`sandboxPolicy.workspaceRoot`, falling back to the tool's working directory). A relative path resolves under that root; an absolute path must resolve inside it. The path must point at a regular file and the file must be at most 20 MiB. Escapes report `invalid_tool_input`, a missing file reports `file_not_found`, and a non-file or oversize input reports `invalid_tool_input`.

`build_pdir_figure_artifact.case_id` must resolve inside the work root (`workbenchCaseRoot` when set, otherwise the workspace root). `specification.sourceRef` and the delivered `filename` are likewise confined to their respective roots. A path outside the root reports `invalid_tool_input` before anything is written.

## Migration

1. Move analyzed images under the workspace, or pass a workspace-relative `image_path`. Absolute paths outside the workspace no longer work.
2. Keep a single A4 scan at 300 dpi well under 20 MiB; downscale or split a larger file before analysis.
3. Pass `case_id` as a name under the configured work root. Absolute case paths that point outside it are rejected.
4. Keep `specification.sourceRef` and output file names inside their roots; update prompts or scripts that wrote outside them.
