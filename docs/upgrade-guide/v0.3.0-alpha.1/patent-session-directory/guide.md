---
kind: upgrade-guide
description: "Patent tools now resolve relative paths against the session working directory instead of the process directory."
---

# Patent tools use the session working directory

English | [中文](guide.zh.md)

## Change

`build_patent_filing`, `verify_patent_filing`, `render_patent_document`, `matter_log_append`, `patent_workflow_run`, and the figure tools used to resolve relative case ids, output directories, and artifact paths against `process.cwd()`. In a packaged app that is the launch or profile directory, so a drafting run wrote the filing DOCX, figures, and workflow run records outside the case and copied them back by hand; `matter_log_append` failed on a relative case directory with `ENOENT`.

They now resolve against the calling session's working directory, the same directory `read`/`write` use. An explicit `outputDir`, `cwd`, or `workbenchCaseRoot` still wins, and a call without an Agent keeps the process directory. A bare case number also matches the workbench's `<case number>_<title>` directory when the match is unique.

## Migration

1. Set `workbenchCaseRoot` when you want a fixed work root; otherwise call the tool from the directory that contains the case.
2. Re-run the delivery that previously landed under the process directory; confirm the DOCX is under `<caseDir>/04-撰写/` and that `<caseDir>/workflow-runs/<runId>.json` exists.
3. If a script or report read the old `data/cases/<caseId>` path under the launch directory, point it at the case directory.
