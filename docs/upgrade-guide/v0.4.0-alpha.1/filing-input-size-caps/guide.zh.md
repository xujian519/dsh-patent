---
kind: upgrade-guide
description: "电子申请读取现在对普通文件执行 64 MiB 上限并按实际解压字节计算 ZIP，新增 verification-view-too-large 问题码。"
---

# 申请文件读取执行文件与解压上限

[English](guide.md) | 中文

## 变更

电子申请输入现在通过有界描述符读取普通文件：案卷包压缩文件、DOCX 压缩文件、交付 PDF 摘要与官方核对视图使用 64 MiB 上限（目录形式案卷包条目保留既有 32 MiB 单条与 128 MiB 总解压上限），交付清单使用 16 MiB 上限，比对参考图使用既有的 30 MiB 图片上限。先以 `fstat` 检查并在分块读取时再次执行上限。`unzipBounded` 通过流式读取器统计实际解压字节，因此声明较小解压大小的 ZIP 头不能再截断内容或绕过单条与总解压上限。

超过 64 MiB 的官方核对视图会以阻断问题码 `verification-view-too-large` 使电子核对失败；超大正式 DOCX 报告 `docx-unreadable` 并说明大小上限；超大交付 PDF 报告 `filing_pdf_unreadable`；超大案卷包压缩文件报告 `filing_electronic_package_too_large`；超大交付清单在清单读取器与 `verifyFigureDelivery` 中报告 `filing_delivery_manifest_unreadable`，在 `buildElectronicDeliveryReport` 中报告 `delivery-manifest-unreadable`。传给这些 API 的取消信号会中断读取。此前 DOCX、PDF、核对视图、交付清单与参考图路径的上限更弱或不存在，ZIP 解压也过于信任头字段，可能把伪造条目静默截断后接受。

## 迁移

1. 将转换案卷包 zip、正式 DOCX、交付 PDF 与核对视图保持在 64 MiB 以内，交付清单保持在 16 MiB 以内，比对参考图保持在 30 MiB 以内；更大的交付物请在核对前拆分或重新导出。
2. 按问题码分支的调用方需要把 `verification-view-too-large` 与现有 DOCX、PDF 及案卷包大小错误码一并处理，并同时处理两条清单问题码（`filing_delivery_manifest_unreadable` 与 `delivery-manifest-unreadable`）。
3. 对使用伪造或异常压缩 ZIP 的文档重新执行电子交付核对；现在按实际解压字节执行限制。
