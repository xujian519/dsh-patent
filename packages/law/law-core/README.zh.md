---
description: "法律域与专利域共用的法条引用机制：引用文本归一化、引用抽取、命题重合度评分、逐条引用判定，以及 citation-verify 工具脚手架。"
kind: "package-reference"
---

# @deepseek-ai/dsh-law-core

[English](README.md) | 中文

## 概述

法律域与专利域共用的法条引用机制：引用文本归一化、引用抽取、命题重合度评分、逐条引用判定，以及 citation-verify 工具脚手架。

## 目录

- [为什么有这个包](#why-it-exists)
- [引用文本](#citation-text)
- [引用抽取](#reference-extraction)
- [命题重合度](#proposition-overlap)
- [逐条判定](#article-decision)
- [工具脚手架](#tool-scaffolding)
- [消费方](#consumers)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## 为什么有这个包

法律域对《民法典》第 143 条的引用与专利域对《专利法》第 26 条的引用跑同一条判定规则：查条目，区分"条文存在"与"条文不存在"、"已转录"与"无人核验过"，再检验条目是否支撑命题。这条规则此前落在专利域核心库里，法律域因此继承了对专利命名与专利发布机制的依赖，且每次规则变更都有两侧漂移的风险。本包是领域中立的家：规则只在这里存一份，各域只保留自己的引用语法、索引、工具名与文案。

<a id="citation-text"></a>
## 引用文本

`normalizeCitationText`、`stripBookMarks`、`trimPunctuation`、`compactCitation` 与 `narrowed` 在解析前归一化被引字符串；`ARTICLE_NUMBER_SOURCE` 是两个域的引用、续指与未识别扫描共用的数字 token 文法；`parseCnNumber` 读取中文数字（`一百一十二` → `112`，接受 `〇` 与 `千`，畸形数字如 `一百零十` 或 `十零` 返回 null），`formatCnNumber`/`formatCitationNumber`/`formatArticleCitation` 渲染 finding 打印的规范形式，包括 `第一百三十三条之一` 这类修正条后缀以及第四级目后缀；`articleReferenceIdentity` 是同法同条引用的去重键，区分基础条、各修正条与各目。被点名的款、项或目不是正整数时，`narrowed` 返回 null，调用方拒绝整条引用，而不是丢掉该字段。

<a id="reference-extraction"></a>
## 引用抽取

`readArticleContinuations` 把连续条号行（`第九十九条至一百零一条`）与并列续引读成逐条的引用，包括多字连接词与目级窄化；`collectReferences` 对文本运行领域语法，返回已解析引用与未解析候选；`collectReferenceCandidates`、`expandReferenceCandidates` 与 `readStatuteArticleCandidates` 暴露扫描所需的精确出现跨度与区间/列表展开；`readStatuteArticleCandidate` 解析单个裸 `第N条…` 提法，供未识别引用扫描使用。`statute-grammar.ts` 导出两个领域共用的条文后缀、区间与列表连接词、右边界、畸形尾检测与未识别 token 源。`scanUnrecognizedReferenceSummary` 在去重词条数与出现总次数旁返回有上限的展示列表；`scanUnrecognizedReferenceCandidates` 先把保留的候选映射成精确已识别跨度再交给该扫描；`scanUnrecognizedReferences` 只返回展示列表，且仅当片段落在精确的已识别跨度内才去掉。`StatuteGroups` 是条文引用模式捕获的命名分组结构，含法律名称；`dedupeReferenceCandidates(expanded, identity)` 按首次出现顺序返回展开候选中去重后的引用。

<a id="proposition-overlap"></a>
## 命题重合度

`textOverlap` 度量命题的加权字对中被条目转录文本承载的比例，`topicOverlap` 把命题与条目主题词匹配；两路信号刻意保持词面，改写过的命题报"无法判定"而非"矛盾"。主题包含判定通过 `normalizeTopic` 折叠 Unicode 兼容宽度与拉丁字母大小写，并忽略空白与标点，因此全角 `ＰＣＴ` 命题能匹配 ASCII `PCT` 主题。逐条判定把法名本身排除在主题匹配之外：它命名整部法律的每一条，对任何一条都不构成支撑。主题词对所引条目从宽、对竞争条目从严：`findCompetingEntries` 认承载命题的转录文本，或点到命题实质部分、或正文承载命题比例至少是所引条目两倍的主题词；较长命题里共享的一个主语词本身不够。`createOverlapIndex` 为每条基线只建一次字对频率，`PROPOSITION_SUPPORT_DEFAULT` 是默认支撑阈值。

<a id="article-decision"></a>
## 逐条判定

`decideArticleCitation` 把一条引用对法条基线判定为 `valid`、`mismatch`、`unmatched`、`out-of-range`、`not-indexed` 或 `unverified`，理由文案使用模型语言；`articleCitationFocus` 把点名款或项的引用窄化到对应文本：被点的款须在 `paragraphs` 的 1..N 列表内并与正文分段一一对齐；被点的项须匹配正文中的项标记（行首 `（一）…` 或 `1.`，以及段内标点后的 `（一）…`）；目引用会被解析并报告 `unverified`，因为索引不记录目结构，且任何窄化引用都不回退整条；无法定位所引款或项的引用报 `unverified` 或 `mismatch`；`articleParagraphNumbers` 返回同一套分段得到的款号，供生成器登记 `paragraphs`；`articleComparableEntries`、`findCompetingEntries`、`PropositionCarrier`、`supportMismatchReason`、`transcribedText`、`truncateProposition` 与 `formatPercent` 是各领域 verify 路径围绕它组装的助手。`truncateProposition` 按字素簇截断，使代理对与组合字符保持完整；`formatPercent` 拒绝非有限或越界值；`resolveSupportThreshold` 按 `SUPPORT_THRESHOLD_MIN` 与 `SUPPORT_THRESHOLD_MAX` 校验调用方的支撑阈值，越界时抛 `RangeError`。`mismatch` 的理由点出承载命题的条目，并引用承载它的原文或主题词。

<a id="tool-scaffolding"></a>
## 工具脚手架

`citationVerifyToolOptions`、`citationVerifyParameters`、`citationVerifyExecute`、`citationVerifyOutputSchema`、`citationVerifyRender`、`citationVerifyReport`、`citationReportLines`、`citationFindingSchema`、`citationInputProblem`、`CITATION_FINDING_DECISION_PROPERTIES` 与 `CITATION_REPORT_PROPERTIES` 以纯值形式构建 citation-verify 工具的框架构件。`citationVerifyReport`、`citationVerifyOutputSchema` 与 `citationVerifyRender` 在截断列表旁携带 `unrecognizedSummary`，`citationReportLines` 报告不同片段数与出现总次数，而不是截断后的长度。`renderCitationDecisionRows`、`resolveCitationDecisionPolicy`、`countCitationDecisions` 与 `missingIndexReason` 是两个工具共用的判定表、处置查找、判定计数与缺索引理由；判定表会转义单元格内的竖线、反斜线与换行符，使动态理由无法拆分行。各领域包以自己的名称与描述注册工具，并拥有表后的说明文字。

<a id="consumers"></a>
## 消费方

`@deepseek-ai/dsh-legal-law` 直接导入本机制；`@deepseek-ai/dsh-patent-core` 转导出它，使专利域保持单一导入面，`@deepseek-ai/dsh-patent-law` 经该转导出消费。新的法条引用域应导入本包，永不导入专利包。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓事项

- **本包不分发法条数据。** 基线、条目与法名是各领域索引包拥有的领域数据，本包只对调用方给定的条目求值。
- **重合度信号是词面的。** 围绕同义词改写的命题够不到主题词与转录文本两路信号，按设计报 `unmatched`；需要语义匹配的部署应在自己的 verify 路径中扩展，而不是在这里。
- **款、项与目窄化失败关闭。** `articleCitationFocus` 只在条目的 `paragraphs` 列表为 1..N 且与转录正文分段一致时隔离所引款，只在所引款正文带有匹配项标记时隔离所引项。缺少 `paragraphs`、元数据与正文不对齐、项标记无法解析或无法定位、同一项号在多款重复出现，以及任何目引用，都会报 `unverified` 或 `mismatch`；只有既不点名款、项也不点名目的引用才按整条正文匹配。
- **领域语法留在各领域。** legal-law 与 patent-law 的 reference 文件保留各自的领域引用语法、索引、工具名与判定表之后的说明，语法由共享的 `statute-grammar.ts` token 构建。逐条判定、判定表与 `tests/fixtures/citation-samples.ts` 中的一致性样例是共享的；`CONFORMANCE_POLICIES` 记下两套默认策略，二者在 `not-indexed` 与 `unverified` 上不同。

### 开发备注

无。
