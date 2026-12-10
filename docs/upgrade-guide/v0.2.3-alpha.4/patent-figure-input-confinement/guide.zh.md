---
description: "附图工具把被分析的图片、案号与证据来源路径限制在各自声明的根目录内。"
kind: upgrade-guide
---

# 附图输入不再越出各自声明的根目录

[English](guide.md) | 中文

## 变更

`analyze_patent_figure.image_path` 现在相对部署工作根解析（`sandboxPolicy.workspaceRoot`，缺省用工具工作目录）：相对路径落在该根下，绝对路径也必须解析到根内。路径必须是普通文件，且不超过 20 MiB。越界报 `invalid_tool_input`，文件不存在报 `file_not_found`，非普通文件或超限报 `invalid_tool_input`。

`build_pdir_figure_artifact.case_id` 必须解析到工作根内（设置了 `workbenchCaseRoot` 用该根，否则用工作区根）；`specification.sourceRef` 与交付文件名同样限制在各自根目录内。越界在任何写入之前报 `invalid_tool_input`。

## 迁移

1. 把被分析的图片放到工作区内，或传工作区相对路径；工作区外的绝对路径不再可用。
2. A4 300 dpi 的单页扫描件通常远小于 20 MiB；更大的文件先缩放或拆分。
3. `case_id` 传工作根下的案号；指向根外的绝对案卷路径会被拒绝。
4. 让 `specification.sourceRef` 与输出文件名留在各自根内，改写越界写入的提示词或脚本。
