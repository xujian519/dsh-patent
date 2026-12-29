# Agent Note: Duplication gate covers the legal domain and cross-domain clones

Status: implemented

[English](2026-10-31-duplication-gate-legal-and-cross-domain.md) | 中文

## Problem

收紧遍按「一次 jscpd 调用一个域」扫描,而 `packages/legal` 不在其中。jscpd 只比较同一次调用所给根目录内的文件,因此两个文件分属不同收紧域时根本不会出现在报告里;仓库级 60 token 阈值又挡住了本议题测到的全部对(最大 58 token)。legal 域因此没有 CI 信号,而共享 `patent-core` / `patent-index-asset` 的 legal/patent 两个域可能悄悄长出同一语义的两份实现。

## Decision

**`packages/legal` 加入收紧域。** `TIGHTENED_DOMAINS` 现在列出 `packages/patent`、`packages/legal`、`packages/document`。每个域仍作为独立的 jscpd 根运行,因此报出的路径保持稳定。

**第二遍一次扫描三个域。** `crossDomainPairs` 只保留两条路径解析到不同 `packages/<group>` 的对。这一遍报出基线之外的对,或已接受的对不再被报出,`pnpm run duplication` 都判失败。

**基线分开记录两类对。** `scripts/duplication-baseline.json` 持有 `pairs` 与 `crossDomainPairs`。`readBaseline` 拒绝缺少任一列表的文件:缺列表是损坏的基线,不是空的接受清单。

**收紧遍读取共享测试模块。** 两个收紧遍都扫描 `tests/` 下除逐用例套件（`*.spec.ts`、`*.e2e.ts`）以外的文件：辅助、夹具与 harness 模块是共享代码，第二份副本等于悄悄分叉；而套件重复的是它自己覆盖的那个用例的编排。实测差距很大——扫描全部测试文件得到 1,649 对，只扫描共享测试模块得到 263 对——因此套件留在门外，共享模块纳入门禁。

## Accepted pairs

域内对直接登记进基线,不再逐对说明:它们是同一域内的平行 evaluator、检索模块、schema 声明、工具脚手架,以及收紧遍现在读取的共享测试模块。2026-12-29 的基线记录 248 对域内克隆——patent 240、legal 6、document 2——与 14 对跨域克隆。

14 对跨域克隆按五类理由接受:

| 对 | 接受理由 |
|---|---|
| `legal-evidence/src/engine.ts` ↔ `patent-core/src/evidence/engine.ts`;`legal-evidence/src/rule-set.ts` ↔ `patent-core/src/evidence/rule-set.ts` | 平行的域引擎。legal 引擎判关联性/合法性/真实性,patent 引擎另有类型特定维度、证明标准与举证责任分配。抽成共享模块会让一个域引入另一个域的词汇。 |
| `legal-evidence/src/tool/evaluate-evidence.ts` ↔ `patent-teams/src/tools.ts`、`patent-tools/src/tool/recognize-chemical-structure.ts`、`tool-literature/src/tool/paper-download.ts` | 工具声明脚手架——入参 schema、描述、注册——不是领域逻辑。 |
| `legal-knowledge/src/shared/memory-store.ts` ↔ `patent-tools/src/review/report.ts` | 各自排序键上的三分支码元序字符串比较器。 |
| `legal-law/src/{baseline,index,verify,tool/law-verify}.ts` ↔ `patent-law/src/{baseline,index,verify,tool/law-verify}.ts` | 同一能力缝在不同语料上的镜像脚手架。legal-law 经清单读取 7,910 个文件的语料,只解析引用点名的法律;patent-law 跑固定基线。重合的是目录解析、错误构造与工具注册。 |
| `document-deliver/src/tool.ts` ↔ `patent-tools/src/tool/{assemble-patent-figures,build-pdir-figure-artifact,import-cad-source}.ts`;`office-kit/src/outputs.ts` ↔ `patent-core-host/src/persist-utils.ts` | 工具入参 schema 里的嵌套 JSON 对象声明,以及两个不同存储上的 `ENOENT` 判定。 |

2026-11-06 更新：`legal-law/src/types.ts` ↔ `patent-core/src/knowledge/article-decision.ts` 对因引用判定规则迁入 `@deepseek-ai/dsh-law-core` 而消失（见 law-core 说明）。

2026-12-29 更新：`legal-law` ↔ `patent-law` 的 `asset-location.ts` 与 `reference.ts` 对,以及 `legal-knowledge` ↔ `patent-knowledge` 的 `install.ts` 与 `types.ts` 对,分别并入 `@deepseek-ai/dsh-index-asset`、`@deepseek-ai/dsh-law-core` 与 `@deepseek-ai/dsh-knowledge-core` 而消失。

## Alternatives considered

**为 legal-law/patent-law 镜像抽取共享模块。** 否决:两条能力缝在语料访问、核验判定与类型上已经分叉(`baseline.ts` 427 对 236 行,`verify.ts` 196 对 487 行)。共享包必须同时承载两套策略,把 7,910 部法律的惰性索引与固定专利基线绑在一起,换来的只是约 200 行脚手架。

**只加 `packages/legal`,不做跨域遍。** 否决:本议题的主要发现是 legal↔patent 克隆不可见,而仓库级 60 token 阈值看不见它们。只覆盖域内挡不住 legal-law 里再复制一份 patent-law。

**用三根合并的一遍取代逐域遍。** 否决:一次合并调用会漏掉单根遍能报出的 3 对 patent 域内克隆,基线会因为这些从未变化的对标为过期。合并遍只用于挑出跨域对。

**在收紧遍里扫描全部测试文件。** 否决:逐用例套件会给基线增加约 1,390 对,其中多数是所属用例自己拥有的编排块,会把门禁要盯的生产克隆淹没。

## Consequences

门禁多跑一次覆盖三域的 jscpd 调用;本地 `pnpm run duplication` 约 6 秒。新增 legal 克隆、新增 legal↔patent 克隆,以及共享测试模块里新增的克隆现在都会在 CI 失败,而不是等评审发现。

已接受的跨域克隆是固定的脚手架。将来若其中一对变得更大,门禁会失败,并要求缩小克隆或显式更新基线。
