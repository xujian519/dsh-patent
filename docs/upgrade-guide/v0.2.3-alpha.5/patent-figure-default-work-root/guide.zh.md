---
kind: upgrade-guide
description: "附图工具在 workbenchCaseRoot 与 figureOutputDir 都未配置时，以部署工作区根为案卷工作根，附图默认落到 <工作区根>/<案号>/04-撰写/。"
---

# 附图默认落案卷目录，不再要求逐案配置

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-tools` 的附图工具（`generate_patent_figure`、`generate_structure_figure`、`build_pdir_figure_artifact`、`record_figure_review`、`verify_patent_figure`）此前只用 `Config.workbenchCaseRoot` 解析案卷目录。未配置该项时，若当前工作目录又不是含 `_matter-log.md` 的案卷目录，调用会失败并报「无法解析案卷目录，且未传入输出目录」。

现在未配置 `workbenchCaseRoot` 时，图工具以部署工作区根（`sandboxPolicy.workspaceRoot`）作为案卷工作根。只要调用带案号，附图就写到 `<工作区根>/<案号>/04-撰写/`；`figureOutputDir` 仍然优先。工作流工具（`patent_workflow_run`、`flexible_plan`、`response_diff`）不使用该回退，行为不变。

影响范围：只配置了部署工作区根、未配置 `workbenchCaseRoot` 或 `figureOutputDir` 的部署。未发布工作区根的部署仍按原样失败，不会写入进程目录。

## 迁移

1. 通常无需改动：附图现在默认落到部署工作区根下的 `<案号>/04-撰写/`。
2. 要把附图固定到某个目录，继续配置 `figureOutputDir`（绝对路径，或相对于工作区根的相对路径）。
3. 要把案卷根与工作区根分开，配置 `workbenchCaseRoot`。
