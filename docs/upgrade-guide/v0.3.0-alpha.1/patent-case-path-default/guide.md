---
kind: upgrade-guide
description: "Patent case ids default to a single directory name; absolute and separated path forms now require allowCasePath."
---

# Patent case ids default to a single directory name

English | [中文](guide.zh.md)

## Change

`lookupCaseRoot()` and the workflow/filing path resolvers used to accept an absolute case id or one containing a separator whenever `workbenchCaseRoot` was not configured. Those forms could place artifacts outside the case tree.

They now accept only a single directory name by default, with or without a configured `workbenchCaseRoot`. An absolute case id or one containing `/` or `\` fails with `invalid_tool_input` unless the deployment sets `allowCasePath: true`. With a configured work root the single-segment rule was already enforced and is unchanged.

Affected surfaces: `patent_workflow_run`, `flexible_plan`, `response_diff`, `build_pdir_figure_artifact`, `verify_patent_figure`, `record_figure_review`, `build_patent_filing`, and `verify_patent_filing`.

## Migration

1. Configurations that call these tools with path-form case ids must set `allowCasePath: true` on both the `dsh-patent-tools` and `dsh-patent-filing` plugin rows. The switch applies whether or not `workbenchCaseRoot` is configured; a path-form id then resolves as given.
2. Otherwise pass a single directory name and configure `workbenchCaseRoot`; the case root becomes `<workbenchCaseRoot>/<caseId>`. With no work root it falls back to `data/cases/<caseId>`.
3. `build_pdir_figure_artifact` still confines its output to the configured work root, or to `cwd` when none is set, even with `allowCasePath: true`.
4. Re-run recorded sessions or scripts that used path-form case ids and inspect their persisted case paths.
