---
kind: upgrade-guide
description: "paper_search 的 arXiv 自由文本查询现在整体作为一个加引号的 all: 短语发送；字段化语法仍原样透传。"
---

# arXiv 自由文本查询加引号

[English](guide.md) | 中文

## 变更

`paper_search` 现在把不以已知字段前缀开头的 arXiv 查询整体作为一个加引号的 `all:"…"` 短语发送。连续空白折叠为一个空格，反斜杠与双引号转义。因此嵌入的冒号、带引号的词、`AND` 与 `OR` 都按字面文本处理。

以 `ti:`、`au:`、`abs:`、`co:`、`jr:`、`cat:`、`rn:`、`id:` 或 `all:` 开头的查询仍作为 arXiv 原生语法原样透传。其他文献数据源不变。

旧行为只加 `all:` 前缀而不加引号，因此 `graph neural network: a survey` 这类自由文本里的冒号会被当成字段语法，可能被拒绝或搜错。

## 迁移

1. 自由文本不需要改；标点现在安全。例如 `graph neural network: a survey` 会变成 `all:"graph neural network: a survey"`。

2. 布尔或字段化查询必须以字段前缀开头。原生语法用 `ti:transformer AND cat:cs.LG`；`attention AND transformer` 现在是字面短语，不再作为布尔查询。

3. 用 `paper_search` 搜一次含冒号的 arXiv 自由文本查询来确认：调用返回结果或正常的零命中，而不是 arXiv 的畸形查询错误。
