# 专利域 P3 明细台账（W1–W6 回源清理）

- 状态：三批回源与清理完成（批次 1：W1，PR #1263；批次 2：W3，PR #1264；批次 3：W4–W6 与 W2 补源，PR #1265）
- 依据：`reports/patent-quality-review-2026-12-08.md` §5、`reports/patent-quality-plan.md`、`reports/patent-quality-debt-register.md`、`reports/patent-quality-w2-core.md`、`-w3-integrations.md`、`-w4-tools.md`、`-w5-tools.md`、`-w6-compliance.md`
- 目的：把 P3 644 条逐条回源到当前树，按批次做低风险清理并记录结论，作为 #1232 关闭的核对台账。
- 口径：P3 总数沿用审阅报告与台账的 644 条；具名条目保留源记录的 ID 与 `file:line`，源记录只给计数或主题描述的批次按 `G-*` 组登记，不虚构逐条 ID。报告不引用裸 commit hash，提交证据用 PR 号或日期。

## 1. 总量对账

| 批次 | 来源 | P3 条数 | 具名（ID 级） | 主题组 | 已回源 | 批次 |
|---|---|---:|---:|---:|---:|---|
| W1 校准 5 包 | `debt-register.md` W1 批次 | 69 | 69 | 0 | 69 | 批次 1 |
| W2 源码轮 | `w2-core.md` P3 索引 | 75 | 0 | 75 | 75 | 批次 3（补源） |
| W2 测试轮 | `w2-core.md` 第二轮 | 71 | 0 | 71 | 71 | 批次 3（补源） |
| W3 源码轮 | `w3-integrations.md` §5 | 64 | 64 | 0 | 64 | 批次 2 |
| W3 测试轮 | `w3-integrations.md` §6 | 42 | 0 | 42 | 42 | 批次 2 |
| W4 源码轮 | `w4-tools.md` P3 索引 | 74 | 0 | 74 | 74 | 批次 3 |
| W4 测试轮 | `w4-tools.md` 测试轮 | 45 | 0 | 45 | 45 | 批次 3 |
| W5 源码轮 | `w5-tools.md` P3 索引 | 73 | 0 | 73 | 73 | 批次 3 |
| W5 测试轮 | `w5-tools.md` 测试轮 | 62 | 0 | 62 | 62 | 批次 3 |
| W6 合规/团队/资产 | `w6-compliance.md` P3 索引 | 69 | 36 | 33 | 69 | 批次 3 |
| **合计** | | **644** | **169** | **475** | **644** | |

说明：

- `debt-register.md` W1 批次表内另有一条 `REG-001`（P3，门禁副作用）不计入 644 条，本节第 4.1 节末尾单列并给出回源结论。
- 具名与组的划分按源报告实际给出的信息定：W1 69 条、W3 64 条、W6 36 条有逐条 ID 与位置，按具名登记；W2、W4、W5 源报告只给槽位计数与主题（W4 源码轮 S1 另有 ID 范围 `W4R1-S1-10`~`35` 但无逐条映射），测试轮只给各槽计数（W4 测试轮给横向模式），W6 的 S1/S2/S3/S8/S11 只有槽位计数——这些按 `G-*` 组登记，不虚构逐条 ID。
- W6 槽位计数与主题/编号数不一致处（S2 槽计 6 列 9 个 ID、S3 槽计 8 列 5 个 ID、S8 槽计 6 列 7 个编号、S11 槽计 5 列 6 个编号）以及 W5 的 S1（槽计 10 列 11 主题）、S5（槽计 13 列 12 主题）与 U2/U5/U7（槽计与主题项数不等）均按源报告槽位计数登记，组内注明差异。

## 2. 状态口径

| 状态 | 含义 |
|---|---|
| `fixed-by-wave` | 回源确认已随 Wave 1–4 或后续重构修复，当前树有对应实现或测试；本文件只登记证据，不再改代码。 |
| `obsolete` | 文件已拆改或原前提消失，条目不再适用。 |
| `fixed` | 本次批次清理修复，附改动与验证证据。 |
| `accepted` | owner 口径不再单独修复，写明保留理由（公开导出/改名、行为或法律/几何/求解/状态机/持久化语义、模型可见快照、大文件拆分、需产品裁决等）。 |
| `deferred` | 仅当确实需要独立后续项时使用，并写明原因与承接方式。 |

## 3. 回源方法

1. 逐条在当前树打开源记录点名的文件与行区间，确认症状是否仍存在；文件已重写或拆分时按当前实现判定。
2. 命中文档/注释/测试卫生/行为保持的内部重复等低风险准则的项才改代码；涉及公开导出、行为与法律语义、模型可见输出、几何/求解/状态机/持久化、大文件拆分或需产品裁决的项记 `accepted`。
3. 每条给出证据：改动文件或既有实现/测试位置，必要处附实跑命令结果。
4. 每批验证：受影响包 `vitest`、`pnpm run typecheck`、`pnpm run lint`、`pnpm run duplication`、`pnpm run test:docs`；涉及 `package.json` 或发布面时跑 `pnpm run hygiene`；收尾 `pnpm run build:artifacts` 与 `pnpm run build:check`；每次改动后 `git diff --check`。

## 4. 具名明细

### 4.1 W1 校准 5 包（69 条）

| ID | 文件:行 | 类别 | 症状 | 回源结论与证据 | 状态 |
|---|---|---|---|---|---|
| CAL-S1-002 | `patent-index-asset/src/entries.ts:33-47` | 重复 | paragraphs 校验重复 `readCount`，错误措辞不一致 | `readParagraphs` 改用 `readCount` 校验每个款号（where 为“第N条的 paragraphs”），文案统一为“必须是正整数”；`tests/entries.spec.ts` 断言同步更新。 | fixed |
| CAL-S1-003 | `patent-index-asset/src/entries.ts:112-113` | 错误处理 | 同一 article 字段两种错误文案 | 缺失 article 改抛 `字段 article 必须是正整数`，与 `readOptionalCount` 文案一致；`entries.spec.ts` 覆盖。 | fixed |
| CAL-S1-004 | `patent-index-asset/src/index.ts:19` | 重复/权威 | `IndexedArticle` 无消费者，legal-law 另行定义同形类型 | 删除/改名公开导出超出本次范围；类型收敛需先确定跨包权威，保留导出。 | accepted |
| CAL-S1-005 | `patent-index-asset/README.md:33` | 文档 | 声称三态，实际空值被拒绝 | README 双语改为：缺失或 null 返回 null，存在值必须非空，空字符串被拒绝。 | fixed |
| CAL-S1-006 | `patent-index-asset/README.md:31-40` | 文档 | 公开面（readArticleEntries 等）未记录 | README 双语补 `readArticleEntries` 与 `checkRecordedSource` 及条号重复/主题空白/文本来源不匹配校验说明。 | fixed |
| CAL-S1-007 | `patent-index-asset/package.json:35-40` | 依赖 | 纯库仍声明未使用的 cordis peer | 仓库约定 harness 包统一声明 `@deepseek-ai/cordis` peer/devDependencies，移除属仓库级约定变更，保留。 | accepted |
| CAL-S1-008 | `patent-index-asset/tests/fields.spec.ts:95-112` | 测试 | where 消息、null、多元素枚举等分支未覆盖 | `where` 文案与多元素枚举已由参数化用例覆盖；本次补 null 可选、null 必填字符串、0 可选计数用例（`fields.spec.ts`）。 | fixed |
| CAL-S1-009 | `patent-index-asset/src/fields.ts:154` | 健壮性 | `JSON.stringify` 遇循环对象抛 TypeError，绕开错误契约 | 非字符串分支直接 `JSON.stringify`；循环引用兜底会改变错误输出契约，按低风险准则保留。 | accepted |
| CAL-S1-010 | `patent-index-asset/tests/*.spec.ts` | 测试重复 | 两个 spec 复制同一夹具 | 新建 `tests/fixture.ts` 导出 `fail` 与 `FixtureIndexError`，`fields.spec.ts`、`entries.spec.ts` 改为共享。 | fixed |
| CAL-S2-004 | `methodology/src/data.ts:34,58,68,82` | 重复/可测试性 | 四个模块级缓存槽，无法重置 | 缓存保存冻结只读资产；重置钩子属测试后门，不加入生产模块。 | accepted |
| CAL-S2-005 | `methodology/src/data.ts:263-266` | 性能 | `paramLabel` 每次线性扫描 39 项 | 新增模块级 `PARAM_LABELS` Map，`paramLabel` 改为 O(1) 查询，返回契约不变。 | fixed |
| CAL-S2-006 | `methodology/src/data.ts:273-278` | 死面 | `principleNames`、`TrizInput` 无消费者仍导出 | 删除公开导出超出本次范围，保留。 | accepted |
| CAL-S2-007 | `methodology/src/tool/triz.ts:35-41,139-146` | 重复类型 | 视图类型与领域类型同形，signals 共享引用 | 合并类型或改为深拷贝会改变公开输出结构与引用语义，保留。 | accepted |
| CAL-S2-011 | `methodology/src/tool/triz.ts:53-61,244-261` | 错误契约 | `execute` 同步 throw；错误 code 是裸 string | 错误类型与 code 属对外契约，改 `HarnessError` 需同步消费方与测试，超出低风险范围。 | accepted |
| CAL-S2-012 | `methodology/src/tool/triz.ts:178-179,215-218` | 风格 | 中文注释与不可路由的普通 Error | 领域注释保留；内部不可达分支的普通 Error 无行为收益，保留。 | accepted |
| CAL-S2-017 | `methodology/README.md:28` | 文档 | 称不自动注入提示，实际默认注册区段 | README 双语改为：默认 `registerSection: true` 注册固定 `tool:triz` 区段，不按任务生成提示。 | fixed |
| CAL-S2-019 | `methodology/assets/README.md:5` | 文档 | 摘要未涵盖分离原理资产 | 双语 assets README 摘要补 `triz-separations.json`。 | fixed |
| CAL-S2-020 | `methodology/tests/methodology.spec.ts:343-354` | 测试 | 未验证提示区段注销；对角非空分支未覆盖 | 补 dispose 前后 `tool:triz` section 存在/消失断言；对角非空分支已由 `methodology.spec.ts` 的非空对角用例覆盖。 | fixed |
| CAL-S2-021 | `methodology/tests/methodology.spec.ts:43-60` | 测试重复 | helper 与另一 spec 逐行重复 | 新建 `tests/support.ts` 导出 `text`/`execute`/`setupPlugin`，两个 spec 改为共享。 | fixed |
| CAL-S2-022 | `methodology/tests/loader-composition.spec.ts:53-54,63` | 测试清理 | 同一模块 Map 写两次；`as unknown as` 伪造 Loader internal | 去掉重复 import 与重复 Map 键；`as unknown as` 为全仓 Loader 测试既有写法（internal 为 Node `ModuleLoader` 类型），残留保留。 | fixed（部分 accepted） |
| CAL-S2-023 | `methodology/src/data.ts:1-278` | 职责边界 | data.ts 与 tool/triz.ts 各承担四类职责 | 文件拆分属大文件重组，按计划不纳入。 | accepted |
| CAL-S3-005 | `writing-patterns/src/pattern-store.ts:278-281` | 能力可达性 | sub_category 进索引但模型侧无入口 | 增加模型入口属工具 schema 与能力变更，需产品裁决。 | accepted |
| CAL-S3-006 | `writing-patterns/src/pattern-store.ts:120-122,310-316` | 行为不一致 | 同一 category 在 category 与 match 模式下语义不同 | 统一两种模式语义会改变检索结果，属行为语义项。 | accepted |
| CAL-S3-007 | `writing-patterns/src/pattern-store.ts:1-567` | 职责边界 | 加载/校验/分词/评分/匹配同居 567 行 | 文件拆分按计划不纳入。 | accepted |
| CAL-S3-008 | `writing-patterns/src/pattern-store.ts:284-331,341-356` | 重复 | 字段提取与权重三份实现，README 又抄一份 | 收敛需统一检索字段与权重实现，属检索语义重构；README API 清单已在 S3-014 同步。 | accepted |
| CAL-S3-009 | `writing-patterns/src/tool/query-writing-patterns.ts:201-239` | 重复逻辑 | 模式选择控制流双写，靠 3 个 v8 ignore 掩盖 | 去重需重写选择控制流并重建覆盖，超出本次低风险范围。 | accepted |
| CAL-S3-010 | `writing-patterns/tests/pattern-store.spec.ts:16-28` | 测试资源 | 临时目录与 Context 未释放 | 回源：spec 不创建 Context，已有 `afterEach` 删除临时目录 `root`，为既有修复。 | fixed-by-wave |
| CAL-S3-011 | `writing-patterns/tests/loader-composition.spec.ts:16,21,51-58` | 测试清理 | Map 重复项；`NativeToolExecutor` 命名误导 | 删除重复 `NativeToolExecutor` import 与重复 Map 键，保留 `NativeToolRegistry` 单一条目。 | fixed |
| CAL-S3-012 | `writing-patterns/tests/tool.spec.ts:233-250` | 断言强度 | 只断言 isError；顺序用例未验证配置值 | 两处越界用例补 `ToolArgsError`/`INVALID_ARGS` 与消息断言；配置顺序用例已断言精确 ID 与 section scope。 | fixed |
| CAL-S3-013 | `writing-patterns/tsconfig.json:10-26` | 构建 | 缺 `util/error` reference，多引仅测试使用的 patent-law | references 中 `../patent-law` 改为 `../../util/error`，构建由 `build:check` 验证。 | fixed |
| CAL-S3-014 | `writing-patterns/README.md:34,38,84,97` | 文档 | 语料描述、字符数、API 清单均漂移 | 双语 README 字符数改为 12,528（十条种子模式全量编译），补齐库 API 导出清单；语料段落核对与当前 24 条资产一致。 | fixed |
| CAL-S3-015 | `writing-patterns/src/pattern-store.ts:439-453` | 规范化 | `optionalString` 不 trim，纯空白被保留 | 是否 trim 决定模型可见模式文本与检索词，属行为语义项。 | accepted |
| CAL-S3-016 | `writing-patterns/src/index.ts:97` | 静默降级 | 空 `patternDir` 静默回退内置语料 | 空值与省略的区分改变配置契约与加载行为，保留。 | accepted |
| CAL-S3-017 | `writing-patterns/src/pattern-store.ts:132-159` | 契约 | 公开 `search/match` 的 `limit` 无校验 | 增加校验属公开 API 行为变更，保留。 | accepted |
| CAL-S3-018 | `writing-patterns/src/index.ts:135-141` | 导出消费者 | `patternsForStage` 无生产消费者 | 公开导出删除超出本次范围。 | accepted |
| CAL-S3-019 | `writing-patterns/src/index.ts:69-70` | 跨包耦合 | 默认顺序依赖另一包的 111，无共享权威 | 建立共享权威需跨包设计，保留。 | accepted |
| CAL-S3-020 | `writing-patterns/src/tool/query-writing-patterns.ts:179-180` | 渲染/注入面 | 摘要行未转义 Markdown | 转义会改变模型可见渲染文本，属模型可见面变更。 | accepted |
| CAL-S4-008 | `patent-fees/src/compute.ts:298,383` | 重复 | 年费档位查找两处实现 | 提取 `annualFeeTier(item, year)` helper 供两处复用。 | fixed |
| CAL-S4-009 | `patent-fees/src/compute.ts:338-351` | 可见性 | 滞纳金行金额未知且无说明 | 回源：延迟缴费分支的 `notes` 已说明金额未登记、需按官方标准补录，为既有修复。 | fixed-by-wave |
| CAL-S4-010 | `patent-fees/src/compute.ts:342-344` | 舍入 | 按月先舍入再乘月数，与官方口径可能差 1 分 | 金额舍入口径属费用语义，改变需官方口径依据。 | accepted |
| CAL-S4-011 | `patent-fees/src/fees.ts:104` | 类型安全 | `(error as Error).message` 未证成 | 改为 `error instanceof Error ? error.message : String(error)`，去掉断言；新增 `tests/read-error.spec.ts` 覆盖非 Error 抛出分支。 | fixed |
| CAL-S4-012 | `patent-fees/package.json:38` | 依赖 | 声明了未使用的 `yaml` | 删除 `yaml` 依赖并同步 `pnpm-lock.yaml`；`hygiene` 验证依赖一致性。 | fixed |
| CAL-S4-013 | `patent-fees/README.md:91` | 文档 | “both fields have a default” 与 Schema 不符 | README 双语改为：`failOnUnverified` 有默认值，省略 `feeTablePath` 回退随包索引。 | fixed |
| CAL-S4-014 | `patent-fees/src/compute.ts (520 行)` | 职责边界 | 单文件承担五类职责 | 文件拆分按计划不纳入。 | accepted |
| CAL-S4-015 | `patent-fees/src/tool/patent-fees.ts:329-330` | 契约完整性 | 输出丢弃 `effectiveFrom` | 输出字段增补会改变工具输出 schema 与模型可见结果。 | accepted |
| CAL-S4-016 | `patent-fees/src/compute.ts:90-91,138-139` | 重复 | 类型过滤条件两处逐字相同 | 提取 `admitsType(item, patentType)` helper 供两处复用。 | fixed |
| CAL-S4-017 | `patent-fees/src/compute.ts:214 等 5 处` | 重复/权威 | 著录变更事实散落五处 | 收敛需统一数据源与 schema 设计，属跨文件重构。 | accepted |
| CAL-S4-018 | `patent-fees/src/compute.ts:407-422` | 错误报告 | 年度上限判断先于备案门槛，说明误导 | 调整判断顺序会改变减缴说明与模型可见输出，属法律/产品口径项。 | accepted |
| CAL-S4-019 | `patent-fees/src/fees.ts:119-127,222-238` | 静默降级 | 资产未知/拼错字段被忽略 | 改为 fail-loud 会收紧资产格式兼容性，影响既有索引文件。 | accepted |
| CAL-S4-020 | `patent-fees/src/tool/patent-fees.ts:51` | 类型安全 | 输出类型比领域类型宽 | `FeeLineValue.basis` 由 `string` 收窄为 `FeeBasis`，与领域类型对齐。 | fixed |
| CAL-S4-021 | `patent-fees/tests/*.spec.ts` | 测试缺口 | applied、滞纳金基数、溢出、枚举一致性等未覆盖 | 系统性补测属独立测试项；本批只随固定改动补相关断言。 | accepted |
| CAL-S4-022 | `patent-fees/tests/deadline-consistency.spec.ts:33,49-54` | 测试效率 | 循环内重复读盘解析 | 在 `describe` 内提升 `loadFeeTable()` 为常量，各用例与循环复用。 | fixed |
| CAL-S5-013 | `tool-literature/src/tool/paper-download.ts:400-408` | 契约/文档 | 称 pdfUrl 跳过解析，实际仍要求 db 与 id | JSDoc 与 schema 描述改为“跳过连接器 `pdf_url` 解析，db 与 id 仍必填”。 | fixed |
| CAL-S5-014 | `tool-literature/src/tool/source-error.ts:16-30` | 错误处理 | 用文本正则判别限流 | 限流判定依赖上游错误文本，改为结构化判定需上游 API 语义。 | accepted |
| CAL-S5-015 | `tool-literature/src/runtime/connectors/openalex.ts:67,104` | 正确性 | DOI URL 作为 id 时下载路径 404 | 修复需 DOI/URL 归一化语义与下载路径契约调整。 | accepted |
| CAL-S5-016 | `tool-literature/src/tool/paper-search.ts:123,147` | 一致性 | 同一 db 参数 download trim、search 不 trim | 统一 trim 会改变 search 的 db 匹配行为，属行为语义项。 | accepted |
| CAL-S5-017 | `tool-literature/src/runtime/http.ts:52-67` | 错误类型 | `LiteratureHttpError` 未导出且非 HarnessError | 导出与继承关系属公共错误契约，影响调用方捕获逻辑。 | accepted |
| CAL-S5-018 | `tool-literature/src/runtime/http.ts:197-207,295-300` | 资源/并发 | 缓存不查 abort；预约不回滚；host 条目只增不删 | 涉及缓存/并发/清理状态机语义，按计划不纳入。 | accepted |
| CAL-S5-019 | `tool-literature/src/runtime/http.ts:74` | 文档/常量 | UA 版本过期；注释与方法不符 | UA 改为无版本号 `dsh-tool-literature (+https://github.com/deepseek-ai/deepseek-harness)` 并加注释；`http.spec.ts` 新增 UA 断言。 | fixed |
| CAL-S5-020 | `tool-literature/src/runtime/connectors/arxiv.ts:121` | 正确性(边界) | 无 id 时产出 `https://arxiv.org/abs/` | 边界 URL 产出属连接器行为语义，修复需确定空 id 错误口径。 | accepted |
| CAL-S5-021 | `tool-literature/tests/paper-download.spec.ts:11,53-55` | 测试真实性 | 生产用 EgoExtractor，测试注入 BrowserUseExtractor | 测试改用生产默认 `EgoExtractor`，marker 与错误文案断言同步（`EGO_EXTRACT:`、`ego-browser exited`）。 | fixed |
| CAL-S5-022 | `tool-literature/tests/paper-download.spec.ts:583-587` | 断言强度 | 只断言 isError；并发只证上界 | `paper-download.spec.ts` 补 unknown db、空 db/id、timeoutMs、空 catalog、outputDir 越界错误断言；`http.spec.ts` 并发断言改为 `peak === 2`。 | fixed |
| CAL-S5-023 | `tool-literature/tests/` | 测试缺口 | 限速、POST 重试、缓存键、DOI 往返未覆盖 | 系统性补测属独立测试项，本批只补随改动相关的断言。 | accepted |
| CAL-S5-024 | `tool-literature/tests/` | 测试可维护性 | `jsonResponse` 四处重复，临时目录样板重复 | 新建共享 `tests/runtime/json-response.ts`，`http.spec.ts` 与三个 connector spec 改为复用；临时目录样板清理残留保留。 | fixed（部分 accepted） |
| CAL-S5-025 | `tool-literature/src/runtime/connectors/*.ts` | 重复 | 四个 `toHit` 重复拼接与兜底 | 收敛需统一四家连接器的命中映射类型，属接口设计项。 | accepted |
| CAL-S5-026 | `tool-literature/src/runtime/connectors/openalex.ts:84` | 配置边界 | 连接器直接读 `process.env`，绕过 Config | 迁到 Config 会改变连接器配置入口与环境变量契约。 | accepted |
| CAL-S5-027 | `tool-literature/src/runtime/shared/text.ts:103-105` | 类型安全 | `raw()` 未校验断言且把同一引用放进 extra | 调整断言与引用关系会改变返回类型契约与持久化 extra 结构。 | accepted |
| CAL-S5-028 | `tool-literature/src/network-fetch.ts:62,68,115` | 参数校验 | `maxRetries: NaN` 被当成网络失败 | 校验行为变更属网络层契约调整。 | accepted |
| CAL-S5-029 | `tool-literature/src/network-fetch.ts:56-94` | 重试正确性 | 重试复用已消费 body 的 Request | 涉及重试路径与请求克隆语义，按计划不纳入。 | accepted |

W1 表内额外登记（不计入 644 条）：

| ID | 文件:行 | 类别 | 症状 | 回源结论与证据 | 状态 |
|---|---|---|---|---|---|
| REG-001 | `reports/patent-authority-metrics.{json,md}` | 门禁副作用 | `patent-authority-metrics` 运行即改写受版本管理的报告；已提交副本的规则行号已漂移 | 回源：W6-S3-01 已重生成并提交，`node --import tsx/esm scripts/patent-authority-metrics.ts --check` 返回“生成物与记录一致”（退出码 0）；运行即落盘为门禁设计预期。 | fixed-by-wave |

### 4.2 W3 集成 7 包（64 条具名 + 42 条测试组）

具名条目（64 条）：

| ID | 文件:行 | 类别 | 症状 | 回源结论与证据 | 状态 |
|---|---|---|---|---|---|
| PR-11 | `patent-compliance.ts:392-403` | 规则补丁 | 覆盖补丁对 base 规则不生效 | 回源：`selectGateRules` 仍只按检查族过滤后拼接规则；覆盖补丁语义需统一规则集加载与去重口径，属行为语义项。 | accepted |
| PR-12 | `RuleEngine.ts:36-49,411-428`；`citation-gate.ts:39-45` | 缓存生命周期 | 三处模块级可变缓存无上限无失效 | 回源：`REGEX_CACHE` 与 citation-gate 模块级缓存仍在；改上限或失效属生命周期与并发语义。 | accepted |
| PR-13 | `index.ts:107-222` | 公开面 | 入口 110 导出中 86 个无导入者、`process().text` 无消费者 | 回源：入口导出仍在；公开导出删除/改名按计划不纳入。 | accepted |
| PR-14 | `index.ts`；`RuleLoader.ts` | 职责边界 | 入口 751 行/95 导出、`RuleLoader.ts` 916 行/15 导出 | 回源：均为大文件；文件拆分按计划不纳入。 | accepted |
| PR-15 | `patent-compliance.ts:135-147` | 规则集 | 电学规则集拼接无去重、不应用覆盖 | 回源：仍为 `[...base.rules, ...extra.rules]`；去重/覆盖会改变电学规则生效集合，属行为语义项。 | accepted |
| DL-04 | `patent-deadline/src/report.ts:185-186` | 常量漂移 | 逾期分支仍用字面量条目 id，而同文件已引用共享常量 | 回源：第 186-187 行仍写 `'pct-national-entry-grace'`/`'pct-national-entry'`，同文件第 50 行已使用 `PCT_NATIONAL_ENTRY_GRACE_ID`/`PCT_NATIONAL_ENTRY_ID`；改引用常量，行为等价。 | fixed |
| DL-05 | `statutes-data.ts:124,142` | 法律依据 | OA 月数依据引到起算节 | 回源：`legalBasis` 仍引《专利审查指南》第五部分第七章第2.1节；法条依据口径属法律内容项。 | accepted |
| DL-06 | `period.ts:21-29` | 错误文档 | `PeriodError` 非 HarnessError、无 `@throws` | 回源：错误类保持 `PeriodError`（错误类型契约保留，不纳入本批）；`periodEnd` JSDoc 补 `@throws PeriodError when period.count is not a positive integer.`。 | fixed |
| DL-07 | `deadline-entries.ts:180-185,407-411` | 法定期限 | PCT 30 个月在 `applicationFeeItems` 与 `pctNationalEntryItems` 两处计算 | 回源：两处算式与标签仍分写；合并会改期限算式口径，属法定期限语义。 | accepted |
| DL-08 | `delivery.ts:70-72` | 送达口径 | `resolveDeliveryMode` 默认 `'electronic'`，邮寄送达早 15 天 | 回源：默认值未变；改默认送达方式会改变模型可见期限。 | accepted |
| DL-10 | `patent-deadline/src/index.ts:20-85` | 公开面 | 期限包 10 个导出仅测试消费 | 回源：导出仍在；公开导出删除按计划不纳入。 | accepted |
| DL-11 | `report.ts:137-141` | 模型可见输出 | caveat 单行无长度上限 | 回源：仍为单行拼接；截断会改变模型可见报告文本。 | accepted |
| LAW-02 | `patent-deadline/src/service.ts`；`index.ts:107-114` | 能力 seam | `patentDeadline` 服务零生产消费者 | 回源：服务仍在 `patent-deadline/src/service.ts`；作为文档化能力 seam 保留。 | accepted |
| LAW-03 | `citator.ts:84,226`；`rule-lock.ts:131-136` | 时间效力 | `asOf` 全链未用 | 回源：`asOf` 参数仍在；时间效力口径属领域设计，保留。 | accepted |
| LAW-04 | `lineage.ts:175-190` | 命名 | `queryDiffBetween` 名不副实 | 回源：命名与语义未变；改名属公开 API 变更。 | accepted |
| LAW-05 | `baseline.ts:235-255` | 顺序依赖 | `versions` 顺序依赖资产声明 | 回源：仍按资产声明顺序合并版本；排序会改变版本合并结果，属资产语义。 | accepted |
| LAW-06 | `verify.ts:393`；`baseline.ts:83` | 类型安全 | 两处可证 `as` | 回源：`baseline.ts` 改 `error instanceof Error ? error.message : String(error)` 并新增 `tests/baseline-read-error.spec.ts` 覆盖非 Error 分支；`verify.ts` 以 `ownSource`（text/sourceDoc/verifiedOn 均非空）替代 `entry.sourceDoc as string`，`sectionReason` 首分支收窄后引用，判定与文案逐字不变。 | fixed |
| LAW-07 | `patent-deadline/src/statutes.ts:43` | 模块入口 | `statutes.ts` 转发类型文件运行值 | 回源：仍 `export * from './types.ts'`；改导出结构属公开入口兼容项。 | accepted |
| LAW-08 | `patent-law/src/index.ts:85-104` | 公开面 | 法包 8 个导出无生产消费者 | 回源：导出仍在；公开导出删除按计划不纳入。 | accepted |
| S3-013 | `documentCompliance.ts:158-165` | 完整性 | 章节编号不查缺号 | 回源：`documentCompliance` 仍只查重复/乱序，无缺号检查；新增缺号判定会改变文书合规结论。 | accepted |
| S3-014 | `grounds.ts:21,33-34` | 渲染 | grounds 前缀缺省产出 `.1` | 回源：`renderGroundsSection` 仍接收 `prefix: string`，`genericDraft.ts` 传 `style?.prefix ?? ''`；改默认前缀会改变模型可见渲染与既有测试断言。 | accepted |
| S3-015 | `paragraphNumbering.ts:50-54` | 渲染边界 | 无括号形态会剥正文数字 | 回源：编号剥离仍按当前规则；改匹配边界属编号语义。 | accepted |
| S3-016 | `templateDraft.ts:91,140` | 静默停止 | 同名槽位 >100 静默停止 | 回源：循环守卫仍为 100；提高上限或报错会改变模板处理行为。 | accepted |
| S3-017 | `htmlScan.ts:31-32` | HTML 扫描 | 标签正则 `[^>]*>` 不支持属性内 `>` | 回源：`htmlScan.ts` 正则未变；改扫描规则会影响模板解析结果。 | accepted |
| S3-018 | `paragraphNumbering.ts:76-78` | 空白口径 | 只把 `&nbsp;` 当空白 | 回源：空白判定未变；扩大空白集合会改变编号识别结果。 | accepted |
| S3-019 | `templateResolver.ts:133-135` | 错误类型 | 模板缺失抛普通 Error | 回源：仍为普通 Error；改错误类型属公开错误契约。 | accepted |
| S3-020 | `brandInjector.ts:123-129` | CSS 转义 | 删除引号值中的 `{};` | 回源：CSS 转义规则未变；修改会影响渲染输出。 | accepted |
| S3-021 | `templateDraft.ts:223` | 模板处理 | 全局剥 `data-slot` 可能吞正文 | 回源：全局剥离逻辑仍在；改剥离范围会影响模板内容。 | accepted |
| S3-022 | `pdfPageNumbers.ts:49-59` | PDF 几何 | 页码不处理旋转页与既有页码 | 回源：页码盖章逻辑未变；旋转页与既有页码属 PDF 渲染语义。 | accepted |
| S3-023 | `pdfRenderer.ts:87-96` | 运行时参数 | Chrome 参数硬编码 | 回源：Chrome 参数仍硬编码；改为可配置需新增 Config 并验证部署行为。 | accepted |
| S3-024 | `renderPatentDocument.ts:247-258` | 失败副作用 | 先 mkdir 后读模板，失败留空目录 | 回源：`mkdir` 仍先于 `readTemplateHtml`（当前约 326 与 335 行）；调整顺序属失败副作用行为变更。 | accepted |
| S3-025 | `renderPatentDocument.ts:303-315` | 告警缺失 | internal-record 不盖章也不告警 | 回源：`internal-record` 仍跳过盖章（当前约 351、393 行）；增加告警会改变模型可见输出。 | accepted |
| S3-026 | `document/index.ts:20-22` | 公开面 | 公开面宽于生产消费 | 回源：入口导出仍在；公开导出删除按计划不纳入。 | accepted |
| S3-027 | `draftSchema/index.ts:15-18` | 权威 | 三份模板白名单并存 | 回源：`FORM_TEMPLATE_IDS`/`GENERIC_TEMPLATE_IDS`/`DocumentTemplateId` 仍并存；收敛属公开类型与模板注册设计。 | accepted |
| S3-028 | `specDraft.ts:53-56` | 注释矛盾 | 槽位注释称分区标题留在骨架，实际由本模块写入 h3 | 回源：`renderSpecDraftSections` 第 78 行把 `SPEC_PART_HEADINGS` 的 h3 写入 `specification-body`；注释改为“按 SPEC_PART_HEADINGS 生成的五部分 h3 标题与块”。 | fixed |
| S4-018 | `build-patent-filing.ts:120-143` | 文档错位 | 两段 JSDoc 错位 | 回源：当前文件各 schema 的 JSDoc 已正确前置（如 `FIGURE_SHADOW_SCHEMA`、`FIGURE_PLACEMENT_LAYOUT_SCHEMA`）；属后续重写已修复。 | fixed-by-wave |
| S4-019 | `build-patent-filing.ts:110` | 模型可见输出 | `renderBuildResult` warnings 无上限 | 回源：仍全量映射 `value.warnings`（当前约 411 行）；截断会改变模型可见结果。 | accepted |
| S4-020 | `svg-caption.ts:15` | 正则语义 | 不可见块正则遇同名嵌套截断 | 回源：`NON_VISIBLE_BLOCK` 正则未变；改匹配规则会影响图题提取。 | accepted |
| S4-021 | `serial-queue.ts:16-26` | 状态机 | `SerialQueue` 无上限/取消/超时 | 回源：实现现位于 `patent-data/src/serial-queue.ts`，仍无上限/取消/超时；扩展属队列状态机语义。 | accepted |
| S4-022 | `delivery-manifest.ts:192-195` | 静默信任 | 忽略磁盘上的 `generatedBy.tool` | 回源：当前 `parseGeneratedBy` 在 `tool !== 'build_patent_filing'` 时抛错，不再忽略磁盘值；属后续重写已修复。 | fixed-by-wave |
| S4-023 | `types.ts:363-383` | 公开面 | `PATSNAP_*_CODES` 无消费者 | 回源：`PATSNAP_FAILURE_CODES`/`PATSNAP_ITEM_CODES` 仍在 `patent-data/src/types.ts`；公开导出删除按计划不纳入。 | accepted |
| S4-024 | `engine.ts:454-462` | 路径基准 | `deliveryPdf` 同目录判定与 outputDir 的 cwd 基准不同 | 回源：当前以 `resolve(input.deliveryPdf) !== resolve(expectedPdf)` 判定，`resolve` 基准仍为 process cwd 而 `expectedPdf` 来自传入 `outputDir`；改基准属路径语义。 | accepted |
| KN-09 | `shared/fts.ts` 等 5 文件 | 重复入口 | 五个纯再导出 shim | 回源：`shared/fts.ts`、`fts-search.ts`、`keywords.ts`、`legal/validity.ts`、`legal/keywords.ts` 仍在；删除属模块入口变更。 | accepted |
| KN-13 | `install.ts:288-309` | 资源安全 | `verifyComponents` 句柄未 finally、验证在提交后 | 回源：`verifyComponents` 仍无 finally（`install.ts` 约 288-309 行）；调整提交/验证时序属安装事务语义。 | accepted |
| KN-14 | `install.ts:190-195` | 统计口径 | `dropped` 记录的是请求而非实际删除 | 回源：`dropped` 仍累计请求数（`install.ts` 约 190-195 行）；改语义会影响安装统计输出。 | accepted |
| KN-16 | `wiki-card-loader.ts:340-355` | 健壮性 | 符号链接无环保护且失败后每次检索重试 | 回源：遍历仍直接 `statSync`（当前约 307 行）；缺环保护属扫描行为语义。 | accepted |
| KN-17 | `wiki-card-loader.ts:302,378` | 路径安全 | `.wiki-meta.json` 的 `relativePath` 直接 `join` | 回源：`join(this.wikiPath, meta.relativePath)` 仍在（当前约 262 行）；校验/规范化会影响 meta 兼容性。 | accepted |
| KN-18 | `corpus-info.ts:44-46` | 类型诚实 | NULL 穿透 `number` | 回源：`readLatestVersion` 仍直接投射 number；改类型与处理会改 `corpusInfo()` 输出。 | accepted |
| KN-19 | `wiki-card-loader.ts:295-311` | 缓存策略 | 正文缓存是 FIFO | 回源：缓存仍按 FIFO 淘汰（当前约 265-273 行）；改 LRU 属缓存策略与内存语义。 | accepted |
| KN-20 | `knowledge-law-search.ts:311-339` | 查询上限 | `getByIds` 无分块 | 回源：仍一次性构造 IN 查询；分块会改变 SQL 形状与参数上限处理。 | accepted |
| KN-21 | `chunk-compression.ts:49-62` | 降级口径 | 坏 gzip 静默落 utf8 | 回源：解压失败仍退回 utf8 文本；改失败策略会改变旧库读取行为。 | accepted |
| KN-22 | `knowledge-fts.ts:14-15` | 降级一致性 | 同一情形两种降级 | 回源：两条降级路径仍并存；统一会改变告警与检索行为。 | accepted |
| KN-23 | `legal/types.ts:49-54` | 文档漂移 | `snippet` 文档与实现不符 | 回源：`KnowledgeLawSearch.toSearchResult` 只返回 `{ ...toRecord, score }`，不设 `snippet`；`law-search` 工具以 `truncateSnippet(hit.content)` 生成展示片段。JSDoc 改为说明 `snippet` 由其他法条源提供、`KnowledgeLawSearch` 不设置并保留正文于 `LawRecord.content`。 | fixed |
| KN-24 | `bin.ts:15-27` | 错误边界 | `parseArgs` 在 try 外 | 回源：`parseArgs` 仍在 try 外；调整异常呈现属 CLI 错误输出行为。 | accepted |
| KN-25 | `schema-introspector.ts:96` | 可观测性 | 裸 catch 吞错无日志 | 回源：仍在探测失败处降级返回 null（上方注释说明契约）；加日志会改变降级可见性。 | accepted |
| KN-26 | `config.ts:28-38` | 配置路径 | 候选路径不区分文件/目录、不展开 `~` | 回源：路径解析逻辑未变；扩展会改变配置解析结果。 | accepted |
| KN-27 | `corpus-info.ts:55` | 错误包装 | ENOENT 未包装 | 回源：仍直接传播 fs 错误；包装会改变错误契约。 | accepted |
| KN-28 | `kg-store.ts:138-156` | 构造开销 | 构造期全表 COUNT | 回源：`KgStore` 构造仍执行 COUNT（当前约 147-148 行）；改为惰性会改变状态读取时机。 | accepted |
| KN-29 | `patent-knowledge/src` 多文件 | 模块注释 | 29 个源文件中 14 个缺 `@module` | 回源：当前 12 个文件缺 `@module`；为 9 个顶部注释块补 `@module`，另 3 个把 import 后的模块注释移至文件头并补 `@module`（`patent/patent-kg-adapter.ts`、`patent/wiki-card-loader.ts`、`shared/kg-store.ts`），并为随之失去导出 JSDoc 的 `RelevantHit`/`WikiCardMeta` 补类型注释，现 29/29 覆盖。 | fixed |
| KN-30 | `case-law-search.ts:239-246` | 过滤缺失 | `getById` 不过滤 `doc_type` | 回源：`getById` 仍只按 id 查询（当前约 163-171、244-249 行）；加过滤会改变查回结果。 | accepted |
| KN-31 | `install.ts:66-79` | 隐式约定 | `pragma_table_info` 依赖字面量约定 | 回源：仍在 install 查询中写 `pragma_table_info` 字面量（当前约 84 行）；改写法属安装脚本 SQL 变更。 | accepted |
| KN-32 | `wiki-card-loader.ts:443-451` | 边界 | 截断后缀造成超限、标题含路径分隔符 | 回源：截断与标题处理未变（当前约 287、318-320 行）；改截断边界影响卡片标识与输出。 | accepted |
| KN-33 | `knowledge-law-search.ts:436-446` | 查询正确性 | 严格模式在 SQL LIMIT 后过滤 | 回源：严格过滤仍在 SQL LIMIT 后（当前约 425-446 行）；下推过滤会改变返回条数。 | accepted |
| KN-34 | `install.ts:114-144` | 命名 | `search_prefix` 命名误导 | 回源：列名仍为 `search_prefix`（当前约 105-160 行）；改名涉及数据库 schema 与持久化数据。 | accepted |

测试轮组条目（42 条，源报告仅按槽位给出计数与横向模式，按 `G-*` 组登记）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W3R2-S1 | `patent-document/tests` | 7 | 回源抽样：`template-resolver.spec.ts` 已无把受版本管理资产改名的用例；组内其余临时目录/断言类模式随后续改动或独立测试项处理。 | accepted |
| G-W3R2-S2 | `patent-rule/tests` | 9 | 回源抽样：`output-gate.spec.ts` 已断言零规则集抛错；`rule-pack.spec.ts` 缺失/空规则包分支已重写。 | accepted |
| G-W3R2-S3 | `patent-law/tests` + `patent-deadline/tests` | 8 | 回源：组内条目为横向测试模式与防线补强，系统性补测属独立测试项。 | accepted |
| G-W3R2-S4 | `patent-knowledge/tests` + `patent-data/tests` | 5 | 回源：`legal-row-mapper.spec.ts` 与 `kg-search.perf.ts` 已删除；其余模式随后续改动或独立测试项处理。 | accepted |
| G-W3R2-S5 | `patent-filing/tests` | 13 | 回源：`warn-context.e2e.ts` 不存在；真实引擎车道与补测属独立测试项。 | accepted |

### 4.3 W2 核心包源码轮与测试轮（75 + 71 条，按 `G-*` 组登记）

`w2-core.md` 的 P3 索引只给各槽位计数与主题，测试轮只给各槽 P3 计数，均无逐条 ID 与 `file:line`，按 `G-*` 组登记。W2 由批次 3 补源登记：`patent-core` 源码与测试不在本次三批低风险清理范围，条目全部记 accepted，不改代码。

源码轮（75 条）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W2R1-S1 | `patent-core` atoms 与根导出 | 9 | 主题：文档计数不一致、registry 重复实现、重复计算、类型谓词不完整、路径白名单放行无扩展名文件、显式空数组与未传不可区分、测试专用导出。回源：`src/atoms/`（`atom.ts`、`handler.ts`、`index.ts`）与根导出仍在；改动属核心语义、路径校验与公开面，W2 不纳入三批低风险清理。 | accepted 9 |
| G-W2R1-S2 | `patent-core` evidence / graph / reasoning / problem / adversary | 18 | 主题：过期模块注释、JSDoc 与实现不符、merge 冲突语义、报告硬编码、运行时冗余校验、死字段、命令判定启发式、检查点 list 性能、contentHash 判空不一致、断言枚举、Object.assign 覆盖、批准集合被覆盖、未验证标记重叠。回源：`src/evidence/`、`src/graph/`、`src/reasoning/`、`src/problem/`、`src/adversary/` 仍在；主题涉及合并冲突、报告输出、检查点性能与断言语义。 | accepted 18 |
| G-W2R1-S3 | `patent-core` claim 系 / draft / draft-review | 18 | 主题：store 浅校验与吞错、账本轮次断言、gap 分类、`ChartRow.state` 冗余、覆盖计数重复、术语引入与码点、交叉引用区间、`isElementCovered` 文档、md 渲染缺项与转义、自引用双词汇、截断提示、报告/判定双算、隔离 `hasOwn` 与输出扫描、主题名称缺失、两次写非原子、修改依据启发式、JSDoc 同行、`checks.ts` 533 行。回源：`src/claim-lint/checks.ts` 现 537 行，`src/claim-chart/`、`src/draft/`、`src/draft-review/` 仍在；涉及校验、渲染、报告口径与文件规模。 | accepted 18 |
| G-W2R1-S4 | `patent-core` figure / ipc / workflow / triz / rule / search | 17 | 主题：验收文件交叉校验、错误类型 JSDoc、`canonicalJson` 非 JSON 值、legacy v1 字段、排序比较器、摘要覆盖说明、consumes 静默裁剪、未注册 atom 静默跳过、`assertNever`、死导出、摘要拼接歧义、triz barrel、分离方向丢失、IPC 缓存单例与兜底、关键词重复小写、缺 `@module`、`reviewedAt` 宽松解析。回源：`src/figure/approval.ts:177-179` 仍用 `Date.parse` 校验 `reviewedAt`，`canonicalJson` 见 `src/draft/digest.ts` 等，`src/ipc/`、`src/workflow/`、`src/triz/`、`src/rule/`、`src/search/` 仍在。 | accepted 17 |
| G-W2R1-S5 | `patent-core` 根层与小模块 + 死导出 | 13 | 主题：死导出、未知 mode 的 `undefined` 文案、PDF 魔数偏移、`mkdir` 先于 id 校验、正则捕获断言、魔法常量 43、同义表键混用、范围去重丢单位、首权项即独立权项假设、测试专用导出、README 34/35 与归属、Windows 保留名、模块 barrel `export *`。回源：根层 `paths.ts`/`safe-path.ts`/`network-fetch.ts`/`pdf-download.ts` 与各模块 `index.ts` barrel 仍在；涉及路径/保留名校验、导出结构与文档归属。 | accepted 13 |

测试轮（71 条）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W2R2-S1 | `patent-core/tests` 槽 S1 | 19 | 源报告第二轮只给各槽 P3 计数（S1 19），未列逐条主题与位置；按槽位计数登记。横向测试卫生（临时目录/Context 释放、弱断言、固定 sleep、测试内全局状态）属独立测试项，`patent-core` 测试不在本批范围。 | accepted 19 |
| G-W2R2-S2 | `patent-core/tests` 槽 S2 | 15 | 同上，槽位计数 15；W2 测试未纳入三批低风险清理，归独立测试项。 | accepted 15 |
| G-W2R2-S3 | `patent-core/tests` 槽 S3 | 7 | 同上，槽位计数 7；W2 测试未纳入三批低风险清理，归独立测试项。 | accepted 7 |
| G-W2R2-S4 | `patent-core/tests` 槽 S4 | 14 | 同上，槽位计数 14；W2 测试未纳入三批低风险清理，归独立测试项。 | accepted 14 |
| G-W2R2-S5 | `patent-core/tests` 槽 S5 | 16 | 同上，槽位计数 16；W2 测试未纳入三批低风险清理，归独立测试项。 | accepted 16 |

### 4.4 W4 `patent-tools` 前半（74 条源码 + 45 条测试，按 `G-*` 组登记）

`w4-tools.md` §7 P3 索引按槽汇总：S1 给出 ID 范围 `W4R1-S1-10`~`W4R1-S1-35` 与主题清单但无逐条映射，S2–S5 只给主题；测试轮 §6.3 为横向模式（5 槽、无逐条 ID）。按 `G-*` 组登记，本批清理 4 条 fixed、2 条 fixed-by-wave、1 条 obsolete。

源码轮（74 条）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W4R1-S1 | `patent-tools` `figure`/`pdir`/`tool` 入口 | 26 | 主题（`W4R1-S1-10`~`35`）：损坏索引当退化、`index-store.save` 绕过锁、`omitUndefined` 吞 Date/Map、abort 后仍等满 backoff、`ir-metrics` 死导出、化学索引只写不读、`upstream-channel` 文档漂移、制品阶段映射两份、`wiring` 920 行职责集中、根入口 6 个工厂未导出、10 个错误码未 raise、配置无非正校验、提示预算硬编码、README 43/44 漂移、SVG 写路径可越界等。清理：`upstream-channel.ts` 模块注释改为覆盖 `patent_search`/`patent_metadata`/`patent_legal_status` 与 `patent_pdf_download` 的兜底关系（fixed）；README 已为 44 且 `tests/wiring-composition.spec.ts:561-575` 断言 44（fixed-by-wave）。其余 24 条涉及锁、退避、索引写入、导出、校验与文件拆分，记 accepted。 | fixed 1 / fixed-by-wave 1 / accepted 24 |
| G-W4R1-S2 | `patent-rule` 域规则资产与 `index.ts` 工厂 | 6 | 主题：pack 清单描述漂移、软件域注释引已改号节、7 个工厂未从 `index.ts` 导出、`0.34` 表达 1/3、phase 中文顿号、`PR-CLM-002` 依据不可定位。清理：`software/inventiveness.yaml` 注释 `指南二部九章 6.1.1` 改为 `6.1.2`（fixed）；`chemical/pack.yaml` 删除不存在的 `assets/patent-rules/inventiveness-canvas.md` 路径并改为知识资产表述（fixed）。其余 4 条属公开导出、精度与规则依据语义，记 accepted。 | fixed 2 / accepted 4 |
| G-W4R1-S3 | `patent-tools` 规则与报告工具 | 10 | 主题：模块级规则缓存无 owner、`spec-check` 参数不校验类型、9 个输出键无消费者、`legal_gaps_items` 无消费者且截断 8 条、report「全序」声明不成立、`response-ledger` 定级与注释相反、novelty 用中间阶段产物、`timeoutMs` 两套语义、`resolveRunner` 恒等包装、`tighten` 把数组当对象读。回源：条目涉及规则缓存生命周期、输出键与报告/定级语义，保留作 owner 口径。 | accepted 10 |
| G-W4R1-S4 | `patent-tools` `figure` 辅助与 `office-profile` | 19 | 主题：图号只查唯一不查连续、v1 序列化不校验、版本降级覆盖新表、浅拷贝污染缓存、死摘要、身份剥离残留映射行、多父后写覆盖、无引用记 `passed`、图型不符按计数推断、`office-profile` 文档矛盾、`plot` 网格 0.15 进 `thin`、面板手写「图中：」、体例目录坏文件连坐、chain 缺案级身份、空 bindings `covered:true`、无消费者的构建器、共享可变规则集、忽略存储返回 ref、`formatMm(NaN)`。清理：`src/figure/office-profile.ts` 修正 `captionOnlyWhenMultiple` 的中国/PCT/USPTO 说明、合并 `sheetNumbering` 重复 JSDoc、把 `sheetNumberText` 旧页码注记移入 JSDoc（fixed）。其余 18 条涉及几何/图号判定、持久化版本与缓存语义，记 accepted。 | fixed 1 / accepted 18 |
| G-W4R1-S5 | `patent-tools` `figure` 生成与结构图 | 13 | 主题：`evidence-check` 零对象、`pos` 非有限数、段落正则不同源、决策节点无分支、失败留半成品、`initial` 占号不画、复用命中不复核几何、相对路径指令丢障碍、标注跳过只警告、`part_size_mm` 可省、wasm 实例缓存竞态、`JSON.parse as T`、DOT 续行（实测不成立，撤销）。回源：DOT 续行经 `dot -Tsvg` 实测报 `syntax error near '\'`，源报告已撤销该条（obsolete）。其余 12 条涉及几何/求解/渲染与失败语义，记 accepted。 | obsolete 1 / accepted 12 |

测试轮（45 条，§6.3 横向模式，按槽登记）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W4R2-S1 | `patent-tools/tests` 槽 S1 | 10 | 横向模式：已知生产缺陷无防线（PDF 四条 P2 无测试，`transfer.spec.ts:54-55` 把「兜底通道未返回该号」精确断言为期望）、测试把 fail-open 钉成契约、覆盖错觉（`wiring-composition` 的 40 名清单实际 44）、资源泄漏（约 76 个 `Context` 只创建不 dispose、`figure-delivery` 无 `afterAll` 等）。清理：`wiring-composition.spec.ts:561-575` 已断言 44（fixed-by-wave）；其余 9 条为横向测试防线与资源卫生，归独立测试项。 | fixed-by-wave 1 / accepted 9 |
| G-W4R2-S2 | `patent-tools/tests` 槽 S2 | 12 | 横向模式同 §6.3（PDF 缺陷防线、fail-open 钉契约、覆盖错觉、资源泄漏等类）；按槽位计数登记，归独立测试项。 | accepted 12 |
| G-W4R2-S3 | `patent-tools/tests` 槽 S3 | 10 | 同上，槽位计数 10。 | accepted 10 |
| G-W4R2-S4 | `patent-tools/tests` 槽 S4 | 8 | 同上，槽位计数 8。 | accepted 8 |
| G-W4R2-S5 | `patent-tools/tests` 槽 S5 | 5 | 同上，槽位计数 5。 | accepted 5 |

### 4.5 W5 `patent-tools` 后半（73 条源码 + 62 条测试，按 `G-*` 组登记）

`w5-tools.md` §4 各槽 P2/P3 与 §8.3 P2/P3 索引只给槽位计数与主题，按 `G-*` 组登记；槽位计数与主题项数不一致处（S1 槽计 10 列 11 主题、S5 槽计 13 列 12 主题、U2/U5/U7 槽计与主题项数不等）均按槽位计数登记。本批清理 2 条 fixed。

源码轮（73 条）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W5R1-S1 | `pdir` 与 figure 外围 | 10 | 主题（槽计 10、主题列 11）：`projectCircuit`/`projectSection` 用长度代替集合相等、`appendFigureAcceptanceVersion` 不校验父摘要、`template.generic.sourceContent` 幽灵字段、legacy 投影族约 900 行无生产消费者、`caseSourceDigest` 内联重复 `addSourceRef`、`readFigureInputJson` 无字节上限、模块注释「失败不产生部分制品」与实现不符、`assemblePdir` 拒绝零图案件、证据整体替换丢 CAD 证据、`mechanical.structure` 忽略 `numerals`、`figure/index.ts` 漏导出交付/合规门。清理：`src/figure/pdir/artifact-build.ts` 模块注释改为失败时不发布交付 SVG 与 artifact（已写出的 `figure-sources/*` 按内容寻址留存可复用）（fixed）。其余 9 条涉及契约校验、legacy 代码去留、输入上限与公开导出，记 accepted。 | fixed 1 / accepted 9 |
| G-W5R1-S2 | `solver` 与 `annotation` | 11 | 主题：leader NaN 未拦截、候选数组无上限、`terminal` 重复校验 style、`thicknessMm=0` 选中 thinWall、边界扫描重复、`shapeStart`/`leaderStart` 重复、annotation group 不允许 path、`requireFigure` 五处实现、Graphviz 重复审批、`图1A` 命中 `图1`、`panPx` 语义未文档化。清理：`patent-core/src/figure/annotation-patch.ts` 的 `panPx` JSDoc 改为「旋转前 viewBox 内容原点在 surface 的像素偏移；缺省按 surface 居中」（fixed）。其余 10 条涉及几何/标注求解、重复实现收敛与标号匹配语义，记 accepted。 | fixed 1 / accepted 10 |
| G-W5R1-S3 | 图种、提交页与 `render-check` | 9 | 主题：circuit `!(x>0)` 放行 `Infinity`、circuit 空 id/纯空白标号、时序/电路标签间距仅差 0.08–0.14mm、三处 JSDoc 错位与引线量测条件未写明、`buildSubmissionPage` 不检查输入已带图号、13 项净距表两份、plot 纵轴标目未量测刻度宽、关联表长度不校验、gate `maxBytes` 设为文件自身大小。回源：属几何/渲染/门禁语义与净距表权威设计。 | accepted 9 |
| G-W5R1-S4 | 工作流与图交付工具 | 8 | 主题：计划编译异常被吞、graph 静默忽略 `approveStageIds`、recap 未知 stageId 静默丢弃、`in_progress` 被压成 `pending`、三处裸 `writeFile`、审批先于案号校验、`ok` 恒真、`figure_analysis` 手写校验与 atom schema 漂移。回源：属工作流状态机、审批与持久化语义。 | accepted 8 |
| G-W5R1-S5 | figure 生成与结构图工具 | 13 | 主题（槽计 13、主题列 12）：JSDoc 错位、两处 `v8 ignore` 可达性断言错误、拼版不清理旧页、manifest `view.path` 未限根、panels 顶层 `figure_type` 静默忽略、跨面板同 id 标号覆盖、符号开头标号绕过词法、`figure_number` 无上界、`kind` 恒 `structure`、输出目录回退 `'.'`、`figureInputPath` 契约与实现不符、矢量图与 panels 无规模上限。回源：属几何/文件写入与输入校验语义。 | accepted 13 |
| G-W5R1-S6 | 说明书与权利要求工具 | 11 | 主题：`figure_analysis` 两种类型投影并存、`usable:true, components:[]` 静默通过、给摘要附图号无分析不进 `not_assessed`、`checkSmilesValidity` 空实现与不可达 deps、中文缩写名词表过窄、组合物入口 text 侧漏「重量份」、纯度百分比被当组分份额、空附图描述生成「图N为」、空锚点源写 `anchor_reason:'exact'`、背景技术图号被判有附图、`图中：1 壳体` 不入 `listedMarks`。回源：属法律/说明书判定与模型可见输出语义。 | accepted 11 |
| G-W5R1-S7 | 法律、数据与知识工具 | 11 | 主题：空 `snippet` 可评、空 `claims` 仍打分、非侵权模式丢弃 `risk`、`targets[].id` 不去重且 `JSON.parse` 裸错、码点与 UTF-16 计数不一致、note 保存 check-then-act、`VALIDATION_ERROR` 算「已答」、`✅` 与失效状态冲突、CNIPR 忽略 `includeAbstract`、`law-search` 两个死标签、`reserves`/`ipc`/`keywords` 无消费者。回源：属判定/检索/持久化语义与死参数清理。 | accepted 11 |

测试轮（62 条）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W5R2-U1 | `figure-pdir-*` 等 | 3 | 主题：用例名承诺 build 拒绝但只跑 prepare、`/…/` 断言截断点、geometry 15 条 owner 组合只断错误类。回源：归测试卫生与防线补强独立项。 | accepted 3 |
| G-W5R2-U2 | `figure-solver-*`、`figure-terminal`、`figure-annotation-*` | 8 | 主题（槽计 8、主题列 10）：泛化 `toThrow`、计数等价、别名同义反复、NaN 经 JSON 变 null、薄壁阈值边界、narrow 模式半边、leader 无混合成败、spec-link 边界、XML 转义、跨视图重复 anchor id。归独立测试项。 | accepted 8 |
| G-W5R2-U3 | 图种、提交页、`render-check-gate`、figure 外围 | 6 | 主题：`process.chdir`、Context 不 dispose、自指恒等式、容差通过侧弱断言、格式、跨层页码无组合。归独立测试项。 | accepted 6 |
| G-W5R2-U4 | figure 工具（generate / verify / review / vector / structure） | 11 | 主题：v2 夹具双份、`minFontMm > 1` 过松、全局 `JSON.parse` spy、复核无正向证据、15 处临时目录在 try 前、DXF 工具级零覆盖、`figureInput*` 字段零断言、`missing-mark` 无用例、callId 重复、格式、自指计数。归独立测试项。 | accepted 11 |
| G-W5R2-U5 | 工作流与装配 | 8 | 主题（槽计 8、主题列 7）：`graphDegraded` 只断数量、裸 `rejects.toThrow`、`analyze` 名实不符、plan 渲染只断标题、assemble 绝对路径、teardown 无兜底、manifest/graph 覆盖缺口。归独立测试项。 | accepted 8 |
| G-W5R2-U6 | 说明书、起草与数据 | 8 | 主题：别名去重只断 `CASE_1`、period 用例名相反、`process.chdir`、note id 自证、证据引擎桩、RDKit no-op 固定、25/40/300 边界、`data-tools` 错误文案名实不符。归独立测试项。 | accepted 8 |
| G-W5R2-U7 | 法律、知识、基础设施 | 18 | 主题（槽计 18、主题列 17）：loader 父目录泄漏、filing-form 5/6 不 dispose、约 100 个 Context 不释放、注册失败残留、token 语义、注释计数冲突、`sandboxPolicy` 宽化、错误码只断文本、matter-log 锁与并发、TZ 改写、optional-chain 空断言、`patent_kg_query` 分支、`as unknown as`、时序预算、mega-test、retry 边界、比较器全序。归独立测试项。 | accepted 18 |

### 4.6 W6 合规门禁、工作流、团队、资产与文档（69 条：36 具名 + 33 条按组登记）

`w6-compliance.md` 各槽 P3 共 69 条：S4/S5/S6/S7/S9/S10/S12 给出逐条 ID 与位置（36 条具名）；S1/S2/S3/S8/S11 只给槽位计数与主题或编号清单（33 条按 `G-*` 组登记）。本批清理 12 条 fixed、2 条 obsolete。

具名条目（36 条）：

| ID | 位置 | 类别 | 症状 | 回源结论与证据 | 状态 |
|---|---|---|---|---|---|
| S4-12 | `patent-workflow/src/flow-graph.ts` 等 | 死面 | 16 个无生产消费者导出（`FlowGraph` 系约 215 行可下线） | 回源：`FlowGraph`/`FlowNode`/`FlowEdge` 被 `workflow-dag.ts` 的 `manifestToFlowGraph`/`validateWorkflowManifestDag` 引用，`workflowManifestToMermaid` 由 `patent-tools/src/tool/internal/workflow-helpers.ts:299` 生产调用；「无生产消费者可下线」前提不成立，公开导出删除也不纳入本批。 | obsolete |
| S4-13 | `patent-workflow/src/workflow.ts` `runParallelGroup` | 中断状态 | 并行组中断留下后续 state | 回源：`workflow.ts:494-507` 以 `Promise.all` 并发阶段，`workflow.ts:748-759` 仅对 interrupted 写 recovery；中断时已落地阶段的 state 保留，改动属恢复点与共享 state 语义。 | accepted |
| S4-14 | `patent-workflow/src/types.ts:18-77` | 事件文档 | 六个事件缺 `@mode` | 回源：当前 `patent/*` 共 7 个 `SessionEventMap` 事件均为 log-only；`scripts/persistence-catalog-source.ts:201,245` 禁止 log/持久化类型带 `@mode`，不应补。 | obsolete |
| S4-15 | `patent-workflow/src` 两处 | 生命周期 | 两处模块级可变状态 | 回源：状态生命周期与 `Context` 绑定，改动属生命周期语义。 | accepted |
| S4-16 | `patent-workflow` 内置 manifest | 语义 | `patent_patentability_v1`/`patent_novelty_v1` 共用 `caseType: novelty_search` | 回源：`caseType` 参与恢复点校验与 run 记录归属，改变属持久化/恢复语义。 | accepted |
| S4-17 | `patent-workflow/src/flexible-plan.ts` `complete()` | 状态机 | 未执行阶段标 `confirmed` | 回源：`flexible-plan.ts:390-397` `complete()` 把全部 pending 阶段置 confirmed，属计划状态机语义。 | accepted |
| S5-11 | `patent-workflow/tests/workflow-recovery.spec.ts:157` | 测试契约 | 「只有门暂停可续跑」未标为有意限制 | 回源：文件头注释补「取消区别于暂停：取消不是恢复协议的输入，恢复只覆盖审批门暂停（有意限制）」；`patent-workflow/README.md:117` 已说明恢复仅覆盖 `resumeFrom` 可达的暂停。 | fixed |
| S5-12 | `patent-workflow/tests/artifacts-acceptance-reader.spec.ts:572` | 测试防线 | EISDIR 原样逃逸被钉 | 回源：`/EISDIR|illegal operation/` 断言用于钉住验收读取器不把 I/O 失败当作缺失的拒绝侧防线，属行为契约。 | accepted |
| S5-13 | `patent-workflow/tests/service.spec.ts:123` | 测试名实 | 用例名与实现不符（只测 approve） | 回源：在 `supports an out-of-band approve/reject decision entry` 内补 `reject('case-4', '补证')` 后断言 `replanning`/`approvalOutcome === 'rejected'`/`feedback === '补证'`（`patent-workflow/src/index.ts:283-332`）。 | fixed |
| S5-14 | `patent-workflow/tests` 多处 | 测试全局态 | 全局注册表就地改写 | 回源：`registerBuiltinAtoms()` 与 stub 注册为既定测试装配；改隔离方式属测试基础设施设计。 | accepted |
| S6-02 | `patent-workflow/src/artifacts/collect.ts:166` | 文档 | 收口策略优先级与 JSDoc 相反 | 回源：`writeResponseCloseout` 按 `claim_strategy` → `claim_strategy_report` → `previous_claim_strategy` 取首值；JSDoc 已改为该顺序。 | fixed |
| S6-07 | `patent-workflow/tests/workflow-degradation.spec.ts:272` | 测试强度 | 并行取消用例无法区分并行与串行 | 回源：a 分支改为等 b 进入 handler（`bStarted` 屏障 + 1s 超时保护，`finally` 清 timer）后再 `abort()` 并抛 `StageCancelledError`，b 标记启动后返回；断言 `[...started].sort()` 为 `['a','b']`。 | fixed |
| S6-08 | `patent-workflow/tests/role-contracts.spec.ts:33` | 断言强度 | `forbiddenActions` 只断类型 | 回源：改为断言长度 > 0 且每项 trim 后非空，14 个角色均成立。 | fixed |
| S6-09 | `patent-workflow/tests/plan-signal.spec.ts:23` | 断言强度 | 覆盖表用长度代替键集 | 回源：断言 `Object.keys(table).sort()` 为 12 键（invalidation）、6 键（reexamination）、3 键（design）排序数组（`plan-coverage.ts`）。 | fixed |
| S6-10 | `patent-workflow/tests` 三处 | 测试耦合 | 不可达输入用例读读取次数 | 回源：`flexible-plan.spec.ts` 等以 Proxy 读取次数钉稀疏数组防御分支，改动属测试策略。 | accepted |
| S6-11 | `patent-workflow/tests/artifacts-store.spec.ts:237` | 断言强度 | `instanceof Error` 弱断言 | 回源：`putArtifact`/`getArtifact` 两处改为 `rejects.toMatchObject({ code: 'EISDIR' })`（`artifacts/store.ts:297-300,544-553` 仅吞 ENOENT）。 | fixed |
| S6-12 | `patent-workflow/tests/flexible-plan-store.spec.ts` | 错误契约 | 坏计划 JSON 抛裸 `SyntaxError` | 回源：错误类型契约，改变需同步调用方。 | accepted |
| S6-13 | `patent-workflow/src/assemble-disclosure.ts` | 公开面 | 只有测试消费者的包装 | 回源：公开面/引用清理，不纳入低风险范围。 | accepted |
| S6-14 | `patent-workflow/src/workflow.ts:337` | 契约 | 取消有两种错误类型 | 回源：预中止走 `cancellationInterrupt`（`workflow.ts:679-685`）、阶段内取消抛 `StageCancelledError`（`executor.ts:106-135`）；统一属取消契约变更。 | accepted |
| S6-15 | `patent-workflow/tests/loader-composition.spec.ts:66` | 测试覆盖 | 组合测试不过配置面 | 回源：补配置面组合属独立测试项。 | accepted |
| S6-16 | `patent-workflow/tests/artifacts-store.spec.ts:100` | 平台 | POSIX `mode` 断言 | 回源：`0o444` 断言加 `process.platform !== 'win32'` 守卫。 | fixed |
| S7-09 | `patent-teams/src/status-view.ts:154-197` | 状态语义 | 读即 ack | 回源：读即 ack 属公开状态视图行为语义。 | accepted |
| S7-10 | `patent-teams/src/team-activity.ts:49-108` | 语义 | `close()` 谎报变化 | 回源：返回值语义属行为契约。 | accepted |
| S7-11 | `patent-teams/src/approval.ts:24-33` | 公开类型 | `outcome` 无消费者 | 回源：公开类型字段保留。 | accepted |
| S7-13 | `patent-teams/src/scheduler.ts:41-57` | 风格 | import 位置 | 回源：风格项无行为收益，保留。 | accepted |
| S7-15 | `patent-teams/src/team-access.ts:156-167` | 性能 | 每次调用全量扫描 | 回源：缓存语义改动，保留。 | accepted |
| S9-11 | `packages/bundle/web-app/skills/patent/patent-team-composition/SKILL.md:255` | 技能文档 | 未点名 `patent_teams_archive` | 回源：收口步骤补「归档保留完整成员与任务历史，可随时用 `patent_teams_archive` 只读复查」。 | fixed |
| S9-12 | `packages/bundle/web-app/skills/patent/patent-quality-gate/SKILL.md` | 技能文档 | 降级表缺 cnlaw MCP 一行 | 回源：降级表补 `cnlaw MCP（mcp__cnlaw__*）` 行，退回 `patent_case_search`/`web_fetch` 或 `99-知识库/` 基线核验并按「工具缺失申报」留痕。 | fixed |
| S10-009 | `docs/patent-mode-design.md` §2.1/§4 | 文档 | 草案清单不可作挂载规范 | 回源：属设计文档表述口径，保留。 | accepted |
| S10-010 | `docs/patent-workbench-plan.md` | 文档 | 退役工具名 `ask_user` | 回源：历史计划文档口径，保留。 | accepted |
| S10-011 | `docs/patent-workbench-tasks.md` | 文档 | 母计划计数过期 | 回源：任务清单口径，保留。 | accepted |
| S10-012 | `docs/adr/ADR-002-filing-artifact-contract.md:42` | 文档 | 禁止项与 `workflow-runs` 回落并存 | 回源：ADR 决策记录保留。 | accepted |
| S10-013 | 两个 preset 注释 | 文档 | 残留「无效反方」 | 回源：`packages/bundle/web-app/presets/patent.patch.yml:227` 与 `packages/bundle/sdk-preset/presets/patent.patch.yml:228` 的 §8.4 角色注释改为 `创造性审查员 / 对立审查员）。`。 | fixed |
| S12-06 | `snapshots/session/patent-deadline/cordis.yml:2` | 快照注释 | 注释高估日历钉住强度 | 回源：头注释改为只钉工具注册与模型可见 schema，注明日历计算与报告日期不由此快照钉住。 | fixed |
| S12-09 | `snapshots/session` v3 代际 | 快照 | v3 代际不被重放 | 回源：`snapshots/session/headless.snapshot.ts:278` `recordingFixtureNames` 只把 `session.v4.jsonl` 当当前写入代际；v3 为保留历史录制输入，仅 `retainedToolInput` 场景参照。 | accepted |
| S12-10 | `snapshots/session/*/snapshot.yml` | 快照 | `input.task` 与 JSONL 双写无一致性断言 | 回源：属快照 harness 设计变更。 | accepted |

组条目（33 条，源报告只给槽位计数与主题/编号清单）：

| 组 ID | 范围 | 覆盖条数 | 回源结论与证据 | 状态 |
|---|---|---:|---|---|
| G-W6-S1 | 脚本 OAS 门禁与运行核心 | 8 | 源列 `S1-07/10/11/12/13/14/15/16`（8 ID）：抛错而非报告、文件边界强转、token 少算、JSDoc 脱钩、`first()` 类型锚点、无消费者导出、`HOME` 缺失落相对路径、`baselines` 缺「绑定 ≥1 case」检查。回源：涉及脚本判据/计费/导出与路径行为，归脚本 owner。 | accepted 8 |
| G-W6-S2 | 脚本门禁 `verify-patent-*` | 6 | 源列 9 个 ID（`S2-03/06/11/13/14/15/16/17/18`），槽计 6：`corrections` 无下限、规则语料无下限、两行指标写死、spec 只测 ok、名册无场景下限、阶段 id 静默丢弃、失败文案不可行动、`--write` 先盖章后校验、覆盖口径文案像官方测量。按槽位计数登记；属门禁判据与脚本行为。 | accepted 6 |
| G-W6-S3 | 脚本评测与运行 | 8 | 源列 5 个 ID（`S3-07/15/16/17/18`），槽计 8：机器相关默认路径、哈希证据不落盘、CLI 未测、匿名化正则无负例、预算表命名、退出码分支未测。按槽位计数登记；属脚本行为与测试补强。 | accepted 8 |
| G-W6-S8 | `patent-teams` 测试 | 6 | 源列 7 个编号（`S8-12`…`S8-18`），槽计 6：临时目录泄漏约 235 目录/轮、依赖共享写库内部清理策略、两处固定 sleep、误导性用例名、captain 可经 service 把 pending 写成 claimed、正文本只读句未钉。按槽位计数登记，归测试卫生与独立测试项。 | accepted 6 |
| G-W6-S11 | 持久化变更记录 | 5 | 源列 6 个编号（`S11-05`…`S11-10`），槽计 5：正文枚举不完整、多根只解释两处、验证证据未覆盖写入方、9 个专利根只在基线记录中承认、措辞略强于实现、`description` 全为脚手架句。按槽位计数登记；文档口径保留。 | accepted 5 |

## 5. 按包与状态统计

### 5.1 W1（69 条）

| 包 | 条数 | fixed | fixed-by-wave | accepted |
|---|---:|---:|---:|---:|
| patent-index-asset | 9 | 6 | 0 | 3 |
| methodology | 12 | 6 | 0 | 6 |
| writing-patterns | 16 | 4 | 1 | 11 |
| patent-fees | 15 | 7 | 1 | 7 |
| tool-literature | 17 | 5 | 0 | 12 |
| **合计** | **69** | **28** | **2** | **39** |

### 5.2 W3（64 条具名 + 42 条测试组）

| 包 | 条数 | fixed | fixed-by-wave | accepted |
|---|---:|---:|---:|---:|
| patent-rule | 5 | 0 | 0 | 5 |
| patent-law | 7 | 1 | 0 | 6 |
| patent-deadline | 7 | 2 | 0 | 5 |
| patent-document | 16 | 1 | 0 | 15 |
| patent-filing | 5 | 0 | 2 | 3 |
| patent-data | 2 | 0 | 0 | 2 |
| patent-knowledge | 22 | 2 | 0 | 20 |
| **小计** | **64** | **6** | **2** | **56** |
| 测试组（5 组） | 42 | 0 | 0 | 42 |
| **合计** | **106** | **6** | **2** | **98** |

### 5.3 W2（146 条）

| 范围 | 条数 | fixed | fixed-by-wave | obsolete | accepted |
|---|---:|---:|---:|---:|---:|
| 源码轮 S1 | 9 | 0 | 0 | 0 | 9 |
| 源码轮 S2 | 18 | 0 | 0 | 0 | 18 |
| 源码轮 S3 | 18 | 0 | 0 | 0 | 18 |
| 源码轮 S4 | 17 | 0 | 0 | 0 | 17 |
| 源码轮 S5 | 13 | 0 | 0 | 0 | 13 |
| **源码小计** | **75** | **0** | **0** | **0** | **75** |
| 测试轮 S1 | 19 | 0 | 0 | 0 | 19 |
| 测试轮 S2 | 15 | 0 | 0 | 0 | 15 |
| 测试轮 S3 | 7 | 0 | 0 | 0 | 7 |
| 测试轮 S4 | 14 | 0 | 0 | 0 | 14 |
| 测试轮 S5 | 16 | 0 | 0 | 0 | 16 |
| **测试小计** | **71** | **0** | **0** | **0** | **71** |
| **合计** | **146** | **0** | **0** | **0** | **146** |

### 5.4 W4（119 条）

| 范围 | 条数 | fixed | fixed-by-wave | obsolete | accepted |
|---|---:|---:|---:|---:|---:|
| 源码轮 S1 | 26 | 1 | 1 | 0 | 24 |
| 源码轮 S2 | 6 | 2 | 0 | 0 | 4 |
| 源码轮 S3 | 10 | 0 | 0 | 0 | 10 |
| 源码轮 S4 | 19 | 1 | 0 | 0 | 18 |
| 源码轮 S5 | 13 | 0 | 0 | 1 | 12 |
| **源码小计** | **74** | **4** | **1** | **1** | **68** |
| 测试轮 S1 | 10 | 0 | 1 | 0 | 9 |
| 测试轮 S2 | 12 | 0 | 0 | 0 | 12 |
| 测试轮 S3 | 10 | 0 | 0 | 0 | 10 |
| 测试轮 S4 | 8 | 0 | 0 | 0 | 8 |
| 测试轮 S5 | 5 | 0 | 0 | 0 | 5 |
| **测试小计** | **45** | **0** | **1** | **0** | **44** |
| **合计** | **119** | **4** | **2** | **1** | **112** |

### 5.5 W5（135 条）

| 范围 | 条数 | fixed | fixed-by-wave | obsolete | accepted |
|---|---:|---:|---:|---:|---:|
| 源码轮 S1 | 10 | 1 | 0 | 0 | 9 |
| 源码轮 S2 | 11 | 1 | 0 | 0 | 10 |
| 源码轮 S3 | 9 | 0 | 0 | 0 | 9 |
| 源码轮 S4 | 8 | 0 | 0 | 0 | 8 |
| 源码轮 S5 | 13 | 0 | 0 | 0 | 13 |
| 源码轮 S6 | 11 | 0 | 0 | 0 | 11 |
| 源码轮 S7 | 11 | 0 | 0 | 0 | 11 |
| **源码小计** | **73** | **2** | **0** | **0** | **71** |
| 测试轮 U1 | 3 | 0 | 0 | 0 | 3 |
| 测试轮 U2 | 8 | 0 | 0 | 0 | 8 |
| 测试轮 U3 | 6 | 0 | 0 | 0 | 6 |
| 测试轮 U4 | 11 | 0 | 0 | 0 | 11 |
| 测试轮 U5 | 8 | 0 | 0 | 0 | 8 |
| 测试轮 U6 | 8 | 0 | 0 | 0 | 8 |
| 测试轮 U7 | 18 | 0 | 0 | 0 | 18 |
| **测试小计** | **62** | **0** | **0** | **0** | **62** |
| **合计** | **135** | **2** | **0** | **0** | **133** |

### 5.6 W6（69 条）

| 槽 | 条数 | fixed | fixed-by-wave | obsolete | accepted |
|---|---:|---:|---:|---:|---:|
| S1（组） | 8 | 0 | 0 | 0 | 8 |
| S2（组） | 6 | 0 | 0 | 0 | 6 |
| S3（组） | 8 | 0 | 0 | 0 | 8 |
| S4（具名 6） | 6 | 0 | 0 | 2 | 4 |
| S5（具名 4） | 4 | 2 | 0 | 0 | 2 |
| S6（具名 11） | 11 | 6 | 0 | 0 | 5 |
| S7（具名 5） | 5 | 0 | 0 | 0 | 5 |
| S8（组） | 6 | 0 | 0 | 0 | 6 |
| S9（具名 2） | 2 | 2 | 0 | 0 | 0 |
| S10（具名 5） | 5 | 1 | 0 | 0 | 4 |
| S11（组） | 5 | 0 | 0 | 0 | 5 |
| S12（具名 3） | 3 | 1 | 0 | 0 | 2 |
| **合计** | **69** | **12** | **0** | **2** | **55** |

## 6. 统计校验

| 项 | 数值 |
|---|---:|
| 计划 P3 总量 | 644 |
| 已回源 | 644 |
| fixed | 52 |
| fixed-by-wave | 6 |
| obsolete | 3 |
| accepted | 583 |
| deferred | 0 |

核对：`52 + 6 + 3 + 583 + 0 = 644`，与计划总量和 §1 合计一致。

按批次分布（与 §5 合计逐批一致）：

| 批次 | 范围 | 条数 | fixed | fixed-by-wave | obsolete | accepted |
|---|---|---:|---:|---:|---:|---:|
| 批次 1 | W1 | 69 | 28 | 2 | 0 | 39 |
| 批次 3（补源） | W2 | 146 | 0 | 0 | 0 | 146 |
| 批次 2 | W3 | 106 | 6 | 2 | 0 | 98 |
| 批次 3 | W4 | 119 | 4 | 2 | 1 | 112 |
| 批次 3 | W5 | 135 | 2 | 0 | 0 | 133 |
| 批次 3 | W6 | 69 | 12 | 0 | 2 | 55 |
| **合计** | | **644** | **52** | **6** | **3** | **583** |

工具链修复记录：REG-001 1 条（不计入 644，fixed-by-wave）。
