---
kind: upgrade-guide
description: "侧栏 DOCX 预览现在默认使用 vendored 的 VibeOffice（Quire）引擎，而不再使用原 Office 预览。"
---

# DOCX 预览默认改用 VibeOffice

[English](guide.md) | 中文

## 变更

在侧栏文档预览中打开 `.docx` 时，默认改由 vendored 的 VibeOffice（Quire）只读引擎渲染，不再使用原 Office 预览（桌面端原生 LibreOfficeKit 视图或 Web 端 PDF 转换）。Quire 的分页与 Word/WPS 更接近，但预览为只读，不提供编辑、保存、打开或打印入口，不报告缺失字体，并通过固定字体栈替换（例如 macOS 上楷体、仿宋会落到 Songti SC）。渲染器下拉仍保留「Office 文档」作为回退，两个渲染器的页数可能不同。`.pptx`、`.xlsx`、`.doc` 不受影响。配置与限制见 [预览 README](../../../../packages/client/ui-sidebar-documentpreview/README.zh.md)。

## 迁移

使用新默认无需操作。若希望所有 `.docx` 继续使用原 Office 预览，在 profile 的 `cordis.patch.yml` 中将 `vibeOfficePreview.enabled` 设为 `false`（或在单个文件的渲染器下拉中选择「Office 文档」）：

```yaml
- id: ui-sidebar-documentpreview
  config:
    vibeOfficePreview:
      enabled: false
```

覆盖会整段替换该行的 `config`；如果 profile 已经为该行设置了 `office`、`excel` 等其他键，请把它们保留在同一个 `config` 块中。可同时设置 `vibeOfficePreview.timeoutMs`（默认 `60000`）调整单次渲染显示可重试失败视图前的等待时限。重新打开一个 `.docx` 确认迁移生效：预览标题栏显示「Office 文档」，且不再加载 VibeOffice iframe。
