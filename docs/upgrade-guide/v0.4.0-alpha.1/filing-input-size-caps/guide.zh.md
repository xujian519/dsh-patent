---
kind: upgrade-guide
description: "电子申请读取现在对普通文件执行 64 MiB 上限并按实际解压字节计算 ZIP，新增 verification-view-too-large 问题码。"
---

# 申请文件读取执行文件与解压上限

[English](guide.md) | 中文

## 变更

电子申请案卷包、DOCX、PDF 摘要与官方核对视图现在都通过同一个有界描述符读取普通文件，先以 `fstat` 检查并在分块读取时再次执行 64 MiB 文件上限。`unzipBounded` 通过流式读取器统计实际解压字节，因此声明较小解压大小的 ZIP 头不能再截断内容或绕过单条与总解压上限。

超过 64 MiB 的官方核对视图会以阻断问题码 `verification-view-too-large` 使电子核对失败；超大正式 DOCX 报告 `docx-unreadable` 并说明大小上限；超大交付 PDF 报告 `filing_pdf_unreadable`；超大案卷包压缩文件报告 `filing_electronic_package_too_large`。传给这些 API 的取消信号会中断读取。此前 DOCX、PDF 与核对视图没有文件大小上限，ZIP 解压也过于信任头字段，可能把伪造条目静默截断后接受。

## 迁移

1. 将转换案卷包 zip、正式 DOCX、交付 PDF 与核对视图保持在 64 MiB 以内；更大的交付物请在核对前拆分或重新导出。
2. 按问题码分支的调用方需要把 `verification-view-too-large` 与现有 DOCX、PDF 及案卷包大小错误码一并处理。
3. 对使用伪造或异常压缩 ZIP 的文档重新执行电子交付核对；现在按实际解压字节执行限制。
