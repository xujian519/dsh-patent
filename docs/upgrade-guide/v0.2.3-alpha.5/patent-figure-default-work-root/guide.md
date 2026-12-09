---
kind: upgrade-guide
description: "Figure tools now use the deployment workspace root as the matter work root when both workbenchCaseRoot and figureOutputDir are unset, so figures default to <work root>/<案号>/04-撰写/."
---

# Figures default to the matter directory, with no per-matter configuration

English | [中文](guide.zh.md)

## Change

The `@deepseek-ai/dsh-patent-tools` figure tools (`generate_patent_figure`, `generate_structure_figure`, `build_pdir_figure_artifact`, `record_figure_review`, `verify_patent_figure`) previously resolved a matter directory only through `Config.workbenchCaseRoot`. Without it, and when the current working directory was not a matter directory containing `_matter-log.md`, the call failed with "无法解析案卷目录，且未传入输出目录".

Now, when `workbenchCaseRoot` is unset, the figure tools use the deployment workspace root (`sandboxPolicy.workspaceRoot`) as the matter work root. A call that names a case id writes its figures to `<workspace root>/<案号>/04-撰写/`; `figureOutputDir` still wins. The workflow tools (`patent_workflow_run`, `flexible_plan`, `response_diff`) do not use this fallback and behave as before.

Affected: deployments that publish a workspace root but configure neither `workbenchCaseRoot` nor `figureOutputDir`. A deployment without a workspace root still fails as before and never writes to the process directory.

## Migration

1. Usually nothing to do: figures now default to `<案号>/04-撰写/` under the deployment workspace root.
2. To pin figures to one directory, keep configuring `figureOutputDir` (an absolute path, or one relative to the workspace root).
3. To keep the matter root separate from the workspace root, configure `workbenchCaseRoot`.
