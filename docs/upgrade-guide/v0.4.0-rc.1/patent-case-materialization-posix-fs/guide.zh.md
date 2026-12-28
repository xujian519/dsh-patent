---
kind: upgrade-guide
description: "专利案件物化与工作区文件读取现在要求 POSIX 目录句柄，并在 Windows 上失败关闭。"
---

# 专利案件物化要求 POSIX 目录句柄

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-case` 中的 `materializeCaseRevision`、`captureCaseExternalChange` 与工作区文件观察现在从规范工作目录根开始，通过 no-follow 目录句柄（macOS 与 Linux 上的 `openat`）解析路径。此前它们先按路径调用 `realpath` 检查符号链接，再按路径发布或读取。

在 Windows 上，这些操作不再退回路径检查：`materializeCaseRevision` 抛出错误码为 `SERVICE_UNAVAILABLE` 的 `PatentCaseProtocolError`，`captureCaseExternalChange` 以 `SERVICE_UNAVAILABLE` 失败，`readCaseMaterializations` 把受影响文件报告为 `unreadable`。除符号链接逃逸与路径段竞争现在会通过目录句柄失败关闭外，macOS 与 Linux 的行为不变。

## 迁移

1. 在提供 POSIX 目录句柄的 macOS 或 Linux 上运行案件物化与外部修改登记。
2. 在 Windows 上继续使用 `readCaseProjection` 与 `readCaseRevision` 查看案件包，避免调用 `materializeCaseRevision` 或 `captureCaseExternalChange`。
3. 在受支持宿主上确认物化已就绪修订会建立绑定与可读文件；在 Windows 上，物化应返回 `SERVICE_UNAVAILABLE` 而不是生成可读文件。
