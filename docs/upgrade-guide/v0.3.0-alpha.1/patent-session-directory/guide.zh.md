---
kind: upgrade-guide
description: "专利工具改为按会话工作目录解析相对路径，不再按进程目录解析。"
---

# 专利工具改用会话工作目录

[English](guide.md) | 中文

## 变更

`build_patent_filing`、`verify_patent_filing`、`render_patent_document`、`matter_log_append`、`patent_workflow_run` 与附图工具此前按 `process.cwd()` 解析相对案号、输出目录与产物路径。打包应用里那是启动目录或 profile 目录，于是撰写运行把申请文件 DOCX、附图与工作流运行记录写到案卷之外，再靠人工复制回来；`matter_log_append` 用相对案卷目录时会以 `ENOENT` 失败。

现在改为按调用会话的工作目录解析，与 `read`/`write` 使用同一目录。显式 `outputDir`、`cwd` 或 `workbenchCaseRoot` 仍然优先；没有 Agent 的调用保留进程目录。裸案号在工作台的 `<案号>_<名称>` 目录唯一命中时，也会按该目录解析。

## 迁移

1. 需要固定工作根时设置 `workbenchCaseRoot`；否则从案卷所在目录调用工具。
2. 重新执行此前落在进程目录下的交付；确认 DOCX 位于 `<案卷目录>/04-撰写/`，且 `<案卷目录>/workflow-runs/<runId>.json` 存在。
3. 若有脚本或报告读取启动目录下的旧 `data/cases/<案号>` 路径，改指向案卷目录。
