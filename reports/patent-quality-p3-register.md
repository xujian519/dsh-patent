# 专利域 P3 明细台账（W1–W6 回源清理）

- 状态：回源与清理进行中（批次 1：W1 已完成回源）
- 依据：`reports/patent-quality-review-2026-12-08.md` §5、`reports/patent-quality-plan.md`、`reports/patent-quality-debt-register.md`、`reports/patent-quality-w2-core.md`、`-w3-integrations.md`、`-w4-tools.md`、`-w5-tools.md`、`-w6-compliance.md`
- 目的：把 P3 644 条逐条回源到当前树，按批次做低风险清理并记录结论，作为 #1232 关闭的核对台账。
- 口径：P3 总数沿用审阅报告与台账的 644 条；具名条目保留源记录的 ID 与 `file:line`，源记录只给计数或主题描述的批次按 `G-*` 组登记，不虚构逐条 ID。报告不引用裸 commit hash，提交证据用 PR 号或日期。

## 1. 总量对账

| 批次 | 来源 | P3 条数 | 具名（ID 级） | 主题组 | 已回源 | 批次 |
|---|---|---:|---:|---:|---:|---|
| W1 校准 5 包 | `debt-register.md` W1 批次 | 69 | 69 | 0 | 69 | 批次 1 |
| W2 源码轮 | `w2-core.md` P3 索引 | 75 | 75 | 0 | 0 | 待定 |
| W2 测试轮 | `w2-core.md` 第二轮 | 71 | 0 | 71 | 0 | 待定 |
| W3 源码轮 | `w3-integrations.md` §5 | 64 | 64 | 0 | 0 | 批次 2 |
| W3 测试轮 | `w3-integrations.md` §6 | 42 | 0 | 42 | 0 | 批次 2 |
| W4 源码轮 | `w4-tools.md` P3 索引 | 74 | 74 | 0 | 0 | 批次 3 |
| W4 测试轮 | `w4-tools.md` 测试轮 | 45 | 0 | 45 | 0 | 批次 3 |
| W5 源码轮 | `w5-tools.md` P3 索引 | 73 | 73 | 0 | 0 | 批次 3 |
| W5 测试轮 | `w5-tools.md` 测试轮 | 62 | 0 | 62 | 0 | 批次 3 |
| W6 合规/团队/资产 | `w6-compliance.md` P3 索引 | 69 | 待回源确认 | 待回源确认 | 0 | 批次 3 |
| **合计** | | **644** | | | **69** | |

说明：

- `debt-register.md` W1 批次表内另有一条 `REG-001`（P3，门禁副作用）不计入 644 条，本节第 4.1 节末尾单列并给出回源结论。
- W2、W4、W5、W6 的具名数与组数沿用源报告计数，进入对应批次时再按逐条/逐组核对并回填本表。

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

## 6. 统计校验

| 项 | 数值 |
|---|---:|
| 计划 P3 总量 | 644 |
| 已回源 | 69 |
| fixed | 28 |
| fixed-by-wave | 2 |
| obsolete | 0 |
| accepted | 39 |
| deferred | 0 |
| 工具链修复记录 | REG-001 1 条（不计入 644，fixed-by-wave） |
