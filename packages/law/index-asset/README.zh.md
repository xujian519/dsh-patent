---
description: "法律域与专利域的随包索引资产格式：YAML 映射读取、严格字段读取器、每个已转录条目都记录的来源与核验字段，以及索引格式错误时抛出的加载错误。"
kind: "package-reference"
---

# @deepseek-ai/dsh-index-asset

[English](README.md) | 中文

## 概述

法律域与专利域的随包索引资产格式：YAML 映射读取、严格字段读取器、每个已转录条目都记录的来源与核验字段，以及索引格式错误时抛出的加载错误。

## 目录

- [为什么有这个包](#why-it-exists)
- [资产目录](#asset-location)
- [字段读取器](#field-readers)
- [已记录的来源](#recorded-source)
- [错误契约](#error-contract)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## 为什么有这个包

`@deepseek-ai/dsh-patent-law`、`@deepseek-ai/dsh-patent-fees` 与 `@deepseek-ai/dsh-legal-law` 各自随包分发一份由人工转录、由插件在加载时读取的 YAML 索引；它们都拒绝格式错误的字段而不是强行转换，也都记录每个条目内容的来源。共用一份实现是为了让这条规则不会在几个包之间漂移——第二份副本会让索引在"null 是什么意思"上产生分歧，而任何门禁都不会察觉。

<a id="asset-location"></a>
## 资产目录

`resolveIndexAssetDir(override, packaged)` 返回索引包读取 YAML 文件的目录：缺省是调用模块旁边的随包目录，非空覆盖值则指向另一个目录。`listIndexYamlFiles(dir)` 以按文件名排序的绝对路径返回该目录下的 `.yaml` 文件，让每个索引包以同一方式枚举随包条目。

<a id="field-readers"></a>
## 字段读取器

每个读取器要么返回资产声明的值，要么以点名该字段的消息拒绝整个文件：`parseYamlMapping(source, label, fail)` 读根映射，另有 `readString`、`readOptionalString`、`readOptionalDate`（日历上存在的 `YYYY-MM-DD`）、`readCount`（不超过 `Number.MAX_SAFE_INTEGER` 的安全正整数）、`readOptionalCount`、`readOptionalBoolean`、`readEnum`（闭集取值）与 `readMapping`。

`readOptional*` 对缺失或为 null 的字段返回 null 而不是默认值，存在值必须非空：空字符串会被拒绝，而不是读成缺失。尚未转录的金额或条号保持缺失，直到有人记录它。`assertKnownFields(root, allowed, where, fail)` 拒绝读取器接受的封闭字段集之外的任何键，并报出字段路径与未知键名。

`readEntryTopics` 返回去除首尾空白的关键词。主题词要与命题原文比对，`[" 新颖性 "]` 这种带空白的写法永远命中不了；关键词本身的拼写保持不变。

<a id="recorded-source"></a>
## 已记录的来源

`readRecordedSource(entry, fail, where?)` 读取随包索引每个条目在内容之外都携带的两个字段：`sourceDoc`（该值取自哪份官方文件）与 `verifiedOn`（有人对照该文件核验的日期）。两者在人工转录之前都是 null，这正是让消费方能区分"已转录的值"与"凭记忆写的值"的依据。`verifiedOn` 非空而 `sourceDoc` 为空会在加载期失败，因为该日期声称对照过一份条目没有点名的文件；反向组合仍然允许，条目可以先记录来源文件，等有人核验后再补日期。`readArticleEntries(entries, fail)` 按封闭 schema 读取条文列表，拒绝带字段路径的未知条目键（如 `articles[0].paragraph`）、重复条号或重复的 `article` + `amendment` 组合、不是从 1 到 N 连续递增的款列表、空白主题列表、文本与来源不匹配的条目，以及已转录却没有记录 `paragraphs` 的条目；`checkRecordedSource(text, source, fail, where)` 把同一配对检查用到已读出的条目上；`sortArticleEntries(entries)` 返回按条号与修正条序号排序的新列表。索引可以在它们旁边加自己的字段——`@deepseek-ai/dsh-patent-fees` 就加了 `effectiveFrom`。

<a id="error-contract"></a>
## 错误契约

`IndexAssetError` 通过 `origin` 携带出问题的文件。读取器接收的是 `AssetFail`（调用方绑定到某个文件的工厂函数）而不是错误类，因此每个索引包保留自己可捕获的错误类型（`LawBaselineError`、`FeeTableError`、`LegalLawBaselineError`），同时共用字段规则；三者都继承 `IndexAssetError`。

<a id="model-experience"></a>
## 模型体验

无：本库是对资产文件的纯校验；所有面向模型的 schema 与结果都由消费它的索引包拥有。

#### KV Cache 影响

独立；本库不产生模型可见内容，因此既不填充也不失效可复用的 KV 缓存前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓事项

- **封闭键集而非完整 schema** —— `readArticleEntries` 拒绝 `article`、`amendment`、`paragraphs`、`topics`、`text`、`sourceDoc`、`verifiedOn` 之外的条目键，`assertKnownFields` 让每个法律根对象声明自己的允许键；把 `paragraphs` 拼成 `paragraph` 这类错误会在加载期带字段路径失败，而不会被读成缺失。取值形态与跨字段规则仍由各索引包自己的测试钉住。
- **条数限制在安全整数内** —— `readCount` 接受不超过 `Number.MAX_SAFE_INTEGER` 的正整数，拒绝更大或非有限数值；`paragraphs` 必须是从 1 到 N 连续递增的序列。
- **日期做日历校验，不做时区换算** —— `readOptionalDate` 拒绝公历上不存在的日期（如 `2025-02-29`），接受任何真实存在的 `YYYY-MM-DD` 日期，不进行时区转换。
- **无插件、无服务、无状态** —— 本包不注册任何东西；宿主通过 import 组合它，它也不是任何 preset 中的一行。

### 开发备注

无。

不发布 companion：本库是对调用方提供文本的纯校验，不拥有持久状态。
