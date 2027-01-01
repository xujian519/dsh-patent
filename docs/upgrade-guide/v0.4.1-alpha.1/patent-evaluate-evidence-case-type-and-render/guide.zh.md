---
kind: upgrade-guide
description: "evaluate_evidence 现在按闭集归一案件类型并拒绝未知值，同时在模型可见结果中渲染类型特定证据明细。"
---

# 证据案件类型校验与明细渲染

[English](guide.md) | 中文

## 变更

过去 `evaluate_evidence` 接受任意非空 `caseType`：带前后空白、大小写或全半角差异、或拼错的值仍匹配 EVI-020，而举证责任评估回退为普通优势证据标准。现在 `normalizeCaseType` 做全半角折叠、去首尾空白、大小写折叠并解析受支持中英文别名到 `invalidation`、`infringement` 或 `new_product_method`；工具对空白或未知值以 `invalid_tool_input` 拒绝。纯引擎对未识别案件类型返回 `unknown` 举证方与标准，`case_type_identified` 判为失败而不是把非空字符串视为已识别。渲染结果新增使用公开四要件逐项满足/分数/说明与缺失要件补证清单、日期认定（认定日期、是否现有技术、基准日、来源、方法、可靠性）、举证难度与证据链完整性；原有三性评分、规则与问题列表保持不变。

## 迁移

1. 传入受支持的规范案件类型或其别名；修正依赖任意字符串被接受或依赖普通标准回退的调用方、夹具与模型。
2. 更新 `evaluate_evidence` 的文本快照断言以包含新增类型特定行，结构化结果断言保持不变。
3. 确认带空白、大小写差异与别名输入得到相同举证标准与 EVI-020 命中，未知或空白值以 `invalid_tool_input` 失败，使用公开输出展示各要件与缺失补证原因。
