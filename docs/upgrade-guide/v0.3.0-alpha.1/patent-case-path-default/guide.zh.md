---
kind: upgrade-guide
description: "专利案号默认只接受单段目录名；绝对路径与含分隔符的相对路径需要显式开启 allowCasePath。"
---

# 专利案号默认只接受单段目录名

[English](guide.md) | 中文

## 变更

`lookupCaseRoot()` 与工作流/成文的路径解析器此前在未配置 `workbenchCaseRoot` 时接受绝对案号或含分隔符的案号，这类形式可能把制品写到案卷树之外。

现在无论是否配置 `workbenchCaseRoot`，默认只接受单段目录名。绝对案号或含 `/`、`\` 的案号会报 `invalid_tool_input`，除非部署设置 `allowCasePath: true`。配置了工作根时的单段约束原本就有，保持不变。

受影响面：`patent_workflow_run`、`flexible_plan`、`response_diff`、`build_pdir_figure_artifact`、`verify_patent_figure`、`record_figure_review`、`build_patent_filing` 与 `verify_patent_filing`。

## 迁移

1. 以路径形式案号调用这些工具的部署，需在 `dsh-patent-tools` 与 `dsh-patent-filing` 两个插件行都设置 `allowCasePath: true`。无论是否配置 `workbenchCaseRoot`，该开关都生效；路径形式案号按原样解析。
2. 否则改传单段案号并配置 `workbenchCaseRoot`，案卷根为 `<workbenchCaseRoot>/<案号>`；未配置工作根时回退到 `data/cases/<案号>`。
3. `build_pdir_figure_artifact` 即使开启 `allowCasePath`，其输出仍限制在配置的工作根（未配置时为 `cwd`）内。
4. 重跑曾用路径形式案号的录制会话或脚本，并核对落盘案卷路径。
