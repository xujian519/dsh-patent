---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-patent-index-asset` 更名为 `@deepseek-ai/dsh-index-asset` 并迁至 `packages/law/index-asset`。"
---

# 随包索引资产库迁入 law 组并更名为 `@deepseek-ai/dsh-index-asset`

[English](guide.md) | 中文

## 变更

随包索引 YAML 资产库从专利域迁至领域中立的 law 组：已发布的包名由 `@deepseek-ai/dsh-patent-index-asset` 改为 `@deepseek-ai/dsh-index-asset`，源码目录由 `packages/patent/patent-index-asset` 迁至 `packages/law/index-asset`。导出的读取器、错误类型与包入口保持不变，`@deepseek-ai/dsh-patent-law`、`@deepseek-ai/dsh-patent-fees` 与 `@deepseek-ai/dsh-legal-law` 已改为依赖新包名。

任何导入该库、引用其源码路径或直接安装它的代码都会受影响。

## 迁移

1. 在 `package.json` 依赖以及 TypeScript 或 JavaScript 导入中，把 `@deepseek-ai/dsh-patent-index-asset` 替换为 `@deepseek-ai/dsh-index-asset`。
2. 把仓库内路径引用从 `packages/patent/patent-index-asset` 更新为 `packages/law/index-asset`，包括 `tsconfig` 项目引用。
3. 运行 `pnpm install` 与类型检查；`parseYamlMapping`、`readString`、`readArticleEntries`、`IndexAssetError` 等未变更导出符号会从新包名解析。
