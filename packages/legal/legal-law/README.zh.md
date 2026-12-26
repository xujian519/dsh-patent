---
description: "DeepSeek Harness 的随包中国法条索引：法条引用解析、逐法记录来源与核验日期的索引、绝不把未转录条文静默放行的引用核验，以及 legal_law_verify 工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-legal-law

[English](README.md) | 中文

## 概述

DeepSeek Harness 的随包中国法条索引：法条引用解析、逐法记录来源与核验日期的索引、绝不把未转录条文静默放行的引用核验，以及 legal_law_verify 工具。

## 目录

- [为什么有这个包](#why-it-exists)
- [随包索引](#shipped-index)
- [引用判定](#citation-decision)
- [工具](#tool)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## 为什么有这个包

一条引用《民法典》第 143 条的法律结论，其质量取决于这个条号背后的条文。索引随部署分发，使引用可以离线核验：先解析引用，再查条文，判定会区分"条文存在"与"条文不存在"，也区分"已转录"与"无人核验过"。引用解析器、条目读取器与命题比对机制通过 `@deepseek-ai/dsh-law-core` 与 `@deepseek-ai/dsh-index-asset` 与 `@deepseek-ai/dsh-patent-law` 共用；本包负责法律域的语法、资产与文案。

<a id="shipped-index"></a>
## 随包索引

每部法律是 `assets/legal-law` 下的一个 YAML 文件，`manifest.json` 以 `[law, document, file]` 登记全部文件。文件声明 `law`、`document`、`revision`、`maxArticle`、`maxVerifiedOn`、`maxSource` 与 `articles` 列表；每个条目携带 `article`、可选的 `amendment`（修正条序号，例如 `第 133 条之一` 的条号为 133、`amendment` 为 1）、可选的 `paragraphs`、`topics`、`text`、`sourceDoc` 与 `verifiedOn`。转录记录是全有或全无：有 `text` 就必须同时有 `sourceDoc` 与 `verifiedOn`，只有来源没有正文同样是加载错误，因此手改索引无法制造核验器要避免的“静默放行”状态。法律根对象与每个条文条目都是封闭 schema：未知或拼错的键会带字段路径使加载失败（例如把 `paragraphs` 拼成 `paragraph`）；已转录 `text` 的条目必须登记 `paragraphs`，即该条目正文自身分段得到的 1..N 款号。

插件加载时检查目录可读、非空并带有清单，否则让部署失败。`maxArticle` 小于索引中的最大条号、或 `maxVerifiedOn` 早于条目的 `verifiedOn` 的文件同样被拒绝，因此文件头与正文不可能描述两个版本的索引。清单解析器拒绝重复的法律名或文件地址，也拒绝任何重复的正式标题或归一化别名（经 NFKC、去除首尾空白、折叠大小写并去掉末尾括号注记），因此两部法律不能共享同一个全名引用。第一次核验通过 `createLegalLawIndex().loadNames` 读取清单，把清单里的法律名与文件标题注册进该实例自己的解析器，随后只解析引用点名的法律；每部法律解析一次并缓存，读取失败后下一次调用可重试。每个 `createLegalLawIndex` 实例持有隔离的解析器，加载另一个索引不会重置先前实例的法律名、别名或已编译模式，核验工具也使用绑定到自身索引的解析器。两步都接受 `AbortSignal`；取消只结束该调用方的等待，与其他调用方共享的读取继续完成，发生在任何事件循环让步期间（包括最后一个文件之后）的取消都会阻止本次加载提交法律名。需要整个语料的调用方仍可使用 `loadLegalLawBaselinesAsync`（逐文件让出事件循环），`loadLegalLawBaselines` 是它的同步版本；整语料加载器与按需清单读取在文件读取失败时都会把底层文件系统错误连同 cause 包装进 `LegalLawBaselineError`；`parseLegalLawBaseline` 解析单个文件；`findLegalArticle` 查一个条号，也可按修正条序号查询。整语料加载器会把法律名与别名发布到 `parseLegalLawReference` 与模块级辅助函数所使用的进程级解析器；后续整语料加载会替换先前的法律名，`legalLawNames` 返回该进程级集合的快照，而按索引实例保留自己的名称表。`baselineDir` 覆盖会替换随包目录，因此该目录必须在 YAML 文件之外一并提供 `manifest.json`。

<a id="citation-decision"></a>
## 引用判定

`parseLegalLawReference` 解析单独成文的引用，`extractLegalLawReferences` 提取一段文本中的全部引用，`formatLegalLawReference` 渲染正式写法，`scanUnrecognizedLegalCitations` 列出解析器无法识别的疑似引用片段。续指包括 `第 143 条、第 144 条`、`第 2 款、第 3 款`，以及 `第 143 条或者第 144 条、第 145 条` 这类多字连接词；完整区间（`第 143 条至第 145 条`、`第 143—145 条`、`第 143~145 条`）展开为每个条号，压缩列表（`第 143、144 条`、`第 143、144、145 条` 或 `第 143 和 144 条`）展开为相同的条文身份。引用的右边界必须落在词法边界：ASCII 字母、数字、下划线、小数数字串或畸形窄化标记会拒绝整条引用，而不是截断成更宽的条号；畸形续指被拒绝且不掩盖前面已解析的合法引用。悬空、倒序或过长的区间以及畸形或未结束的压缩列表会交给未识别扫描。以 `第 133 条之一` 写成的修正条是独立引用，带 `amendment` 序号；它只解析到带该序号的条目，格式化会渲染后缀（`《刑法》第一百三十三条之一`）。悬空或被结构截断的 `之` 后缀（如 `第 133 条之` 或 `第 133 条之第 2 款`）不会折叠成基础条，而是留给 `scanUnrecognizedLegalCitations`；`第 133 条之规定` 这类所有格表述仍解析为基础条。第四级 `第 X 目` 引用会解析到 `subitem`，并保留在引用、finding 与格式化输出中；由于索引不转录目元数据，目引用报告 `unverified`，绝不回退核验更宽的条或项。`scanUnrecognizedLegalCitationsSummary` 在去重词条数与出现总次数旁边返回有上限的展示列表，核验报告打印这些总数，而不是把截断后的列表长度当成正文中出现次数。`verifyLegalCitation` 把一条引用判定为 `valid`、`mismatch`、`unmatched`、`out-of-range`、`not-indexed` 或 `unverified`；命题先按主题词、再按加权字符对重合度与已转录条文比对。另一条文要成为命题的归宿，须由其转录文本承载，或由点到命题实质部分、或正文承载命题比例至少是所引条文两倍的主题词承载；mismatch 的理由会点出该条并引用证据，仅在较长命题里出现的一个主语词不能据此指认正确的引用有误。主题词与命题比较会折叠 Unicode 兼容宽度与拉丁字母大小写，因此全角 `ＰＣＴ` 能匹配 ASCII `PCT` 主题。`supportThreshold` 必须是 `[0.0001, 1]` 内的有限数；`verifyLegalCitation`、`verifyLegalCitations` 与 `decideArticleCitation` 会以 `RangeError` 拒绝其他值，工具构造会以 `LegalLawVerifyToolError` 代码 `invalid_support_threshold` 拒绝。一条引用只配一条命题并贴所引原文措辞：概述式释义、或一条复合命题配多条引用，报 `unmatched`。`resolveLegalCitationPolicy` 按部署的策略集映射判定，`renderLegalCitationRows` 渲染工具返回的判定表，并转义单元格内的竖线、反斜线与换行符，使动态理由无法拆分行。随包默认拦截 `not-indexed` 与 `unverified`，patent-law 的默认对这两类告警。两套默认记在 law-core 的 `CONFORMANCE_POLICIES`。

<a id="tool"></a>
## 工具

`legal_law_verify` 接受可选的 `text`（从中提取引用）、可选的 `references`（按原文逐条给出）与可选的 `proposition`（引用所支持的命题）；`text` 与 `references` 至少要给一个，空的 `text` 且无 references 是输入错误。结果携带 findings、`blocked` 标志、按判定分组的计数、`unrecognized` 展示列表，以及带有不同片段数、出现总次数和截断状态的 `unrecognizedSummary`。

<a id="model-experience"></a>
## 模型体验

### legal_law_verify 工具

#### 模型看到什么

注册一个名为 `legal_law_verify` 的工具，参数为上述 `text`、`references` 与 `proposition`；两者都没给时是错误，而不是一次没有 finding 的成功核验。每条 finding 携带原始引用、法律、条号、可选的修正条序号、款、项或目、判定、处置与理由；结果还携带 `blocked`、判定计数、`unrecognized` 与 `unrecognizedSummary`。工具描述写明六种判定、未转录的条文绝不报告为已核验，以及"不是恰好一条引用"属于输入错误。

#### Token 影响

工具启用期间每次请求都有固定的定义开销；每次结果是一张短表加说明，在压缩之前随会话重发。

#### KV Cache 影响

仅追加；新出现的结论文本位于可复用的请求前缀之后，不会使已有 KV-cache 条目失效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓事项

- **只转录了十七部核心法律。** 民法典、刑法、公司法、劳动法、劳动合同法、民事诉讼法、刑事诉讼法、行政诉讼法、专利法、商标法、著作权法、反不正当竞争法、个人信息保护法、行政处罚法、行政许可法、行政复议法与仲裁法带有条文正文、来源文件与转录日期；其余自动生成的文件仍是 `text: null`，引用它们会返回 `unverified`。转录日期记录的是从该来源文件的机械抄录，不代表有资质的人读过回稿。默认策略拦截 `unverified` 与 `not-indexed` 引用；语料更窄的部署可通过 `Config` 放宽。
- **覆盖范围是生成语料，不是经审阅的纲要。** `assets/legal-law` 持有数千个按法拆分的文件，主题词由脚本推导；生成器漏掉的法律或条文会报告 `not-indexed`，即使该规定确实存在。一个已知的源语料缺口影响已转录集合：语料缺刑事诉讼法第 128 条。以 `第 N 条之一` 写成的修正条按 `amendment` 序号单独索引（刑法中 53 条），不并入基础条。因此 `unverified` 或 `not-indexed` 只说明本索引收了什么，不说明中国法律有什么。
- **命题比对是字面的。** 主题词与加权字符对只比较字符；换用同义表述的命题会报告 `unmatched`，必须由人工阅读；多部条文共有的套话会降低但不能消除错误匹配。只与所引条文共享一个主语词的释义不会变成 mismatch：只有转录文本或点到命题实质部分的主题词才能把另一条指认为命题的归宿。一条引用应配一条贴该条原文措辞的命题。
- **款、项与目窄化失败关闭。** 每条已转录条文都登记 `paragraphs` 款列表，由其正文自身分段得出（混入正文的 markdown 或章标题不算段落）。引用列表之外的款报 `mismatch`；条目缺少 `paragraphs` 或元数据与正文分段无法对齐时，点名款的引用报 `unverified`，不回退整条。点名项的引用只在所引款正文带有匹配项标记（`（一）…`，或行首 `1.`）时窄化；项标记无法解析或正文未保留项结构报 `unverified`，正文有项但缺少该项报 `mismatch`；同一项号在多款重复出现时必须补写款号，报 `unverified`。段内项标记只在标点之后识别，因此像 `第（四）项` 这样的句中交叉引用不是项标记。`第 X 目` 引用会被解析并渲染，但因索引不记录目结构而报告 `unverified`，绝不回退到更宽的条或项。
- **未识别的片段是警告，不是拦截。** `unrecognized` 列出未参与判定的片段，本身不会置 `blocked`，`unrecognizedSummary` 则报告不同片段数与出现总次数，其中展示列表最多十项。畸形后缀、续指、区间与压缩列表会列在这里，而不会被截断成更宽的引用。解析器读不了的款或项（`第十十款`、`第十十项`、`第（十十）项`）会拒绝整条引用：写在 `text` 里时片段列在这里，写在 `references` 里时改为输入错误。片段只有落在已解析引用的跨度内，才会从列表去掉。
- **基线正确性由内容负责。** 任何运行时观察都无法证明某个条目的正文就是现行官方文本；只有记录的来源与日期可以，门禁检查引用与索引成员关系，不检查法律正确性。

### 开发备注

无。
