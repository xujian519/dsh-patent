# 专利域 P3 明细台账（W1–W6 回源清理）

- 状态：回源与清理进行中（批次 1：W1 已出 PR #1263；批次 2：W3 已回源并清理）
- 依据：`reports/patent-quality-review-2026-12-08.md` §5、`reports/patent-quality-plan.md`、`reports/patent-quality-debt-register.md`、`reports/patent-quality-w2-core.md`、`-w3-integrations.md`、`-w4-tools.md`、`-w5-tools.md`、`-w6-compliance.md`
- 目的：把 P3 644 条逐条回源到当前树，按批次做低风险清理并记录结论，作为 #1232 关闭的核对台账。
- 口径：P3 总数沿用审阅报告与台账的 644 条；具名条目保留源记录的 ID 与 `file:line`，源记录只给计数或主题描述的批次按 `G-*` 组登记，不虚构逐条 ID。报告不引用裸 commit hash，提交证据用 PR 号或日期。

## 1. 总量对账

| 批次 | 来源 | P3 条数 | 具名（ID 级） | 主题组 | 已回源 | 批次 |
|---|---|---:|---:|---:|---:|---|
| W1 校准 5 包 | `debt-register.md` W1 批次 | 69 | 69 | 0 | 69 | 批次 1 |
| W2 源码轮 | `w2-core.md` P3 索引 | 75 | 75 | 0 | 0 | 待定 |
| W2 测试轮 | `w2-core.md` 第二轮 | 71 | 0 | 71 | 0 | 待定 |
| W3 源码轮 | `w3-integrations.md` §5 | 64 | 64 | 0 | 64 | 批次 2 |
| W3 测试轮 | `w3-integrations.md` §6 | 42 | 0 | 42 | 42 | 批次 2 |
| W4 源码轮 | `w4-tools.md` P3 索引 | 74 | 74 | 0 | 0 | 批次 3 |
| W4 测试轮 | `w4-tools.md` 测试轮 | 45 | 0 | 45 | 0 | 批次 3 |
| W5 源码轮 | `w5-tools.md` P3 索引 | 73 | 73 | 0 | 0 | 批次 3 |
| W5 测试轮 | `w5-tools.md` 测试轮 | 62 | 0 | 62 | 0 | 批次 3 |
| W6 合规/团队/资产 | `w6-compliance.md` P3 索引 | 69 | 待回源确认 | 待回源确认 | 0 | 批次 3 |
| **合计** | | **644** | | | **175** | |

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

## 6. 统计校验

| 项 | 数值 |
|---|---:|
| 计划 P3 总量 | 644 |
| 已回源 | 175 |
| fixed | 34 |
| fixed-by-wave | 4 |
| obsolete | 0 |
| accepted | 137 |
| deferred | 0 |
| 工具链修复记录 | REG-001 1 条（不计入 644，fixed-by-wave） |
