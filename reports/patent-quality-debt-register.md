# 专利域质量债务台账

> 由 `reports/patent-quality-plan.md` 定义。P0 当天修复；P1–P3 只登记，W7 汇总重排。
> 本文件的 W1 批次来自 5 路校准审阅（index-asset / methodology / writing-patterns / patent-fees / tool-literature）。

## 图例

- 严重度：**P0**（分数 ≥16 或命中硬条件）/ **P1**（10–15）/ **P2**（5–9）/ **P3**（≤4）
- 状态：`open` / `fixed` / `deferred`（附原因）
- Wave：计划执行完毕后重排，审阅期内留空

### W1 批次口径说明

- 5 路执行者各自定义了严重度口径；本表**沿用各路原始分级**，仅对以下跨口径例外统一重打分：
  - `CAL-S4-002` P2 → **P1**：模型被告知"已减缴"，实际无任何减缴金额。
  - `CAL-S4-006` P2 → **P1**：类型过滤造成的"确定零"与"不适用"不可区分，未来漏条目会静默给出 0 元完整合计。
  - `CAL-S5-003` P2 → **P1**：SSRF 面（待威胁模型确认；若模型输入按不可信处理则应升 P0）。
- 抽样复核：18 条全部成立（S1 2/2、S2 4/4、S3 4/4、S4 3/3、S5 5/5）。
- 本批 **P0 = 0**。

## 台账（W1 批次，104 条）

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| CAL-S1-001 | patent-index-asset/src/fields.ts:29 | 错误处理 | `error as Error` 断言且丢失原始错误链 | P2 | S | open |
| CAL-S1-002 | patent-index-asset/src/entries.ts:33-47 | 重复 | paragraphs 校验重复 `readCount`，错误措辞不一致 | P3 | S | fixed（#1263） |
| CAL-S1-003 | patent-index-asset/src/entries.ts:112-113 | 错误处理 | 同一 article 字段两种错误文案 | P3 | S | fixed（#1263） |
| CAL-S1-004 | patent-index-asset/src/index.ts:19 | 重复/权威 | `IndexedArticle` 无消费者，legal-law 另行定义同形类型 | P3 | S-M | accepted（见 P3 台账） |
| CAL-S1-005 | patent-index-asset/README.md:33 | 文档 | 声称三态，实际空值被拒绝 | P3 | S | fixed（#1263） |
| CAL-S1-006 | patent-index-asset/README.md:31-40 | 文档 | 公开面（readArticleEntries 等）未记录 | P3 | S | fixed（#1263） |
| CAL-S1-007 | patent-index-asset/package.json:35-40 | 依赖 | 纯库仍声明未使用的 cordis peer | P3 | S | accepted（见 P3 台账） |
| CAL-S1-008 | patent-index-asset/tests/fields.spec.ts:95-112 | 测试 | where 消息、null、多元素枚举等分支未覆盖 | P3 | S | fixed（#1263） |
| CAL-S1-009 | patent-index-asset/src/fields.ts:154 | 健壮性 | `JSON.stringify` 遇循环对象抛 TypeError，绕开错误契约 | P3 | S | accepted（见 P3 台账） |
| CAL-S1-010 | patent-index-asset/tests/*.spec.ts | 测试重复 | 两个 spec 复制同一夹具 | P3 | S | fixed（#1263） |
| CAL-S2-001 | methodology/src/data.ts:26-42 | 状态/契约 | 模块级缓存返回可变实例，消费者可污染全进程 | P2 | S | open |
| CAL-S2-002 | methodology/src/data.ts:29,198-210 | 错误处理 | `JSON.parse as T` 完全信任磁盘；校验器未从入口导出 | P2 | S | open |
| CAL-S2-003 | methodology/src/data.ts:44-56 | 契约 | 非法参数返回 `[]`，与"矩阵空格"同值且未文档化 | P2 | S | open |
| CAL-S2-004 | methodology/src/data.ts:34,58,68,82 | 重复/可测试性 | 四个模块级缓存槽，无法重置 | P3 | S | accepted（见 P3 台账） |
| CAL-S2-005 | methodology/src/data.ts:263-266 | 性能 | `paramLabel` 每次线性扫描 39 项 | P3 | S | fixed（#1263） |
| CAL-S2-006 | methodology/src/data.ts:273-278 | 死面 | `principleNames`、`TrizInput` 无消费者仍导出 | P3 | S | accepted（见 P3 台账） |
| CAL-S2-007 | methodology/src/tool/triz.ts:35-41,139-146 | 重复类型 | 视图类型与领域类型同形，signals 共享引用 | P3 | S | accepted（见 P3 台账） |
| CAL-S2-008 | methodology/src/tool/triz.ts:175-192 | 正确性(潜在) | 对角格有条目时 separations 被渲染隐藏 | P2 | S | open |
| CAL-S2-009 | methodology/src/tool/triz.ts:267-270 | 静默降级 | 解析不到的原理编号被丢弃，误报为矩阵缺口 | P2 | S | open |
| CAL-S2-010 | methodology/src/tool/triz.ts:228-237 | 输入契约 | schema 缺 `minimum`/`maximum`，只靠运行时校验 | P2 | S | open |
| CAL-S2-011 | methodology/src/tool/triz.ts:53-61,244-261 | 错误契约 | `execute` 同步 throw；错误 code 是裸 string | P3 | S | accepted（见 P3 台账） |
| CAL-S2-012 | methodology/src/tool/triz.ts:178-179,215-218 | 风格 | 中文注释与不可路由的普通 Error | P3 | S | accepted（见 P3 台账） |
| CAL-S2-013 | methodology/src/prompt.ts:7-12 | 重复/成本 | 提示区段与工具描述重复且默认常驻 | P2 | S | open |
| CAL-S2-014 | methodology/tsconfig.json:10-23 | 构建 | 缺 `util/error` 的 project reference | P2 | S | open |
| CAL-S2-015 | methodology/package.json:43-52 | 依赖 | 测试 import 的 `session-projection`、`tool-registry-native` 未声明 | P2 | S | open |
| CAL-S2-016 | methodology/README.zh.md:89-93 | 文档 | 中文 README 多出一段，双语不对等 | P2 | S | open |
| CAL-S2-017 | methodology/README.md:28 | 文档 | 称不自动注入提示，实际默认注册区段 | P3 | S | fixed（#1263） |
| CAL-S2-018 | methodology/assets/README.md:73 | 文档可执行性 | 计数命令引用未定义变量 `i`，运行即 ReferenceError | P2 | S | open |
| CAL-S2-019 | methodology/assets/README.md:5 | 文档 | 摘要未涵盖分离原理资产 | P3 | S | fixed（#1263） |
| CAL-S2-020 | methodology/tests/methodology.spec.ts:343-354 | 测试 | 未验证提示区段注销；对角非空分支未覆盖 | P3 | S | fixed（#1263） |
| CAL-S2-021 | methodology/tests/methodology.spec.ts:43-60 | 测试重复 | helper 与另一 spec 逐行重复 | P3 | S | fixed（#1263） |
| CAL-S2-022 | methodology/tests/loader-composition.spec.ts:53-54,63 | 测试清理 | 同一模块 Map 写两次；`as unknown as` 伪造 Loader internal | P3 | S | fixed（部分 accepted，#1263） |
| CAL-S2-023 | methodology/src/data.ts:1-278 | 职责边界 | data.ts 与 tool/triz.ts 各承担四类职责 | P3 | M | accepted（见 P3 台账） |
| CAL-S3-001 | writing-patterns/src/pattern-store.ts:75-122 | 契约 | 重复 id 时 `all` 保留两条而 `byId` 只留一条 | P2 | S | open |
| CAL-S3-002 | writing-patterns/package.json:46-56 | 依赖 | 测试依赖 `session-projection`、`tool-registry-native` 未声明 | P2 | S | open |
| CAL-S3-003 | writing-patterns/src/prompt.ts:14-17 | 提示契约 | 空索引时仍称"The `<pattern_index>` block below" | P2 | S | open |
| CAL-S3-004 | writing-patterns/src/tool/query-writing-patterns.ts:147,175-186 | 信息完整性 | 截断后不报命中总数，模型不知还有多少条 | P2 | M | open |
| CAL-S3-005 | writing-patterns/src/pattern-store.ts:278-281 | 能力可达性 | sub_category 进索引但模型侧无入口 | P3 | M | accepted（见 P3 台账） |
| CAL-S3-006 | writing-patterns/src/pattern-store.ts:120-122,310-316 | 行为不一致 | 同一 category 在 category 与 match 模式下语义不同 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-007 | writing-patterns/src/pattern-store.ts:1-567 | 职责边界 | 加载/校验/分词/评分/匹配同居 567 行 | P3 | M | accepted（见 P3 台账） |
| CAL-S3-008 | writing-patterns/src/pattern-store.ts:284-331,341-356 | 重复 | 字段提取与权重三份实现，README 又抄一份 | P3 | M | accepted（见 P3 台账） |
| CAL-S3-009 | writing-patterns/src/tool/query-writing-patterns.ts:201-239 | 重复逻辑 | 模式选择控制流双写，靠 3 个 v8 ignore 掩盖 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-010 | writing-patterns/tests/pattern-store.spec.ts:16-28 | 测试资源 | 临时目录与 Context 未释放 | P3 | S | fixed-by-wave |
| CAL-S3-011 | writing-patterns/tests/loader-composition.spec.ts:16,21,51-58 | 测试清理 | Map 重复项；`NativeToolExecutor` 命名误导 | P3 | S | fixed（#1263） |
| CAL-S3-012 | writing-patterns/tests/tool.spec.ts:233-250 | 断言强度 | 只断言 isError；顺序用例未验证配置值 | P3 | S | fixed（#1263） |
| CAL-S3-013 | writing-patterns/tsconfig.json:10-26 | 构建 | 缺 `util/error` reference，多引仅测试使用的 patent-law | P3 | S | fixed（#1263） |
| CAL-S3-014 | writing-patterns/README.md:34,38,84,97 | 文档 | 语料描述、字符数、API 清单均漂移 | P3 | S | fixed（#1263） |
| CAL-S3-015 | writing-patterns/src/pattern-store.ts:439-453 | 规范化 | `optionalString` 不 trim，纯空白被保留 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-016 | writing-patterns/src/index.ts:97 | 静默降级 | 空 `patternDir` 静默回退内置语料 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-017 | writing-patterns/src/pattern-store.ts:132-159 | 契约 | 公开 `search/match` 的 `limit` 无校验 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-018 | writing-patterns/src/index.ts:135-141 | 导出消费者 | `patternsForStage` 无生产消费者 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-019 | writing-patterns/src/index.ts:69-70 | 跨包耦合 | 默认顺序依赖另一包的 111，无共享权威 | P3 | S | accepted（见 P3 台账） |
| CAL-S3-020 | writing-patterns/src/tool/query-writing-patterns.ts:179-180 | 渲染/注入面 | 摘要行未转义 Markdown | P3 | S | accepted（见 P3 台账） |
| CAL-S4-001 | patent-fees/src/compute.ts:7 | 文档 | 模块注释称所有金额未转录，实际 18/20 有金额 | P2 | S | open |
| CAL-S4-002 | patent-fees/src/compute.ts:423,449 | 错误报告 | 无金额时仍报 `applied: true`、"已按减缴计算" | **P1** | S | fixed（W1） |
| CAL-S4-003 | patent-fees/src/tool/patent-fees.ts:129,138-149 | 重复/权威 | 枚举在 Schema 与常量表两处，无测试对齐 | P2 | M | open |
| CAL-S4-004 | patent-fees/src/tool/patent-fees.ts:105 | 契约漂移 | 工具描述硬编码可配置索引的内容事实 | P2 | M | open |
| CAL-S4-005 | patent-fees/src/compute.ts:243, src/money.ts:45 | 金额边界 | 乘积与求和无安全整数检查 | P2 | S | open |
| CAL-S4-006 | patent-fees/src/compute.ts:90-93,148-149 | 合计语义 | 类型过滤导致的排除被当作确定零，`complete: true` | **P1** | M | fixed（W1） |
| CAL-S4-007 | patent-fees/assets/fees/cn-fees.yaml | 功能缺口 | `grant-registration` 无条目，授权环节永远无合计 | P2 | M | open |
| CAL-S4-008 | patent-fees/src/compute.ts:298,383 | 重复 | 年费档位查找两处实现 | P3 | S | fixed（#1263） |
| CAL-S4-009 | patent-fees/src/compute.ts:338-351 | 可见性 | 滞纳金行金额未知且无说明 | P3 | S | fixed-by-wave |
| CAL-S4-010 | patent-fees/src/compute.ts:342-344 | 舍入 | 按月先舍入再乘月数，与官方口径可能差 1 分 | P3 | S | accepted（见 P3 台账） |
| CAL-S4-011 | patent-fees/src/fees.ts:104 | 类型安全 | `(error as Error).message` 未证成 | P3 | S | fixed（#1263） |
| CAL-S4-012 | patent-fees/package.json:38 | 依赖 | 声明了未使用的 `yaml` | P3 | S | fixed（#1263） |
| CAL-S4-013 | patent-fees/README.md:91 | 文档 | "both fields have a default" 与 Schema 不符 | P3 | S | fixed（#1263） |
| CAL-S4-014 | patent-fees/src/compute.ts (520 行) | 职责边界 | 单文件承担五类职责 | P3 | M | accepted（见 P3 台账） |
| CAL-S4-015 | patent-fees/src/tool/patent-fees.ts:329-330 | 契约完整性 | 输出丢弃 `effectiveFrom` | P3 | S | accepted（见 P3 台账） |
| CAL-S4-016 | patent-fees/src/compute.ts:90-91,138-139 | 重复 | 类型过滤条件两处逐字相同 | P3 | S | fixed（#1263） |
| CAL-S4-017 | patent-fees/src/compute.ts:214 等 5 处 | 重复/权威 | 著录变更事实散落五处 | P3 | M | accepted（见 P3 台账） |
| CAL-S4-018 | patent-fees/src/compute.ts:407-422 | 错误报告 | 年度上限判断先于备案门槛，说明误导 | P3 | S | accepted（见 P3 台账） |
| CAL-S4-019 | patent-fees/src/fees.ts:119-127,222-238 | 静默降级 | 资产未知/拼错字段被忽略 | P3 | M | accepted（见 P3 台账） |
| CAL-S4-020 | patent-fees/src/tool/patent-fees.ts:51 | 类型安全 | 输出类型比领域类型宽 | P3 | S | fixed（#1263） |
| CAL-S4-021 | patent-fees/tests/*.spec.ts | 测试缺口 | applied、滞纳金基数、溢出、枚举一致性等未覆盖 | P3 | M | accepted（见 P3 台账） |
| CAL-S4-022 | patent-fees/tests/deadline-consistency.spec.ts:33,49-54 | 测试效率 | 循环内重复读盘解析 | P3 | S | fixed（#1263） |
| CAL-S5-001 | tool-literature/package.json:45-55 | 依赖 | 运行时 import `dsh-util-values` 却只在 devDependencies | **P1** | S | fixed（W1） |
| CAL-S5-002 | tool-literature/src/network-fetch.ts:74-83,109-112 | 超时/生命周期 | 超时不覆盖 body 读取，可永久挂起 | P2 | M | open |
| CAL-S5-003 | tool-literature/src/tool/paper-download.ts:117-127,319-329 | 安全(SSRF) | 模型提供 URL 不限 scheme/host，不阻断私网，重定向不复核 | **P1** | M | fixed（W1） |
| CAL-S5-004 | tool-literature/src/tool/paper-download.ts:131 | 边界 | 响应体无上限，可 OOM | P2 | M | open |
| CAL-S5-005 | tool-literature/src/runtime/connectors/semantic-scholar.ts:85-92 | 安全/URL | id 未编码即拼入路径，其他连接器都编码 | P2 | S | open |
| CAL-S5-006 | tool-literature/src/runtime/connectors/semantic-scholar.ts:88 | 性能 | 每次请求都拉全部 references/citations 标题 | P2 | S | open |
| CAL-S5-007 | tool-literature/src/tool/paper-download.ts:117-145 | 重复/错误处理 | PDF 取回与三检两处实现，论文侧无重试与结构化错误 | P2 | M | open |
| CAL-S5-008 | tool-literature/src/network-fetch.ts:1-271 | 职责边界 | 通用网络层住在文献包，专利工具反向依赖 | P2 | M | open |
| CAL-S5-009 | tool-literature/tsconfig.json:6-8 | 类型安全 | 关闭三项严格选项（专利域唯一） | P2 | M | open |
| CAL-S5-010 | tool-literature/src/tool/paper-search.ts:107-121 | 契约完整性 | 强契约下数组无 `items`，校验形同虚设 | P2 | S | open |
| CAL-S5-011 | tool-literature/tests/paper-download.spec.ts:26 等 | 类型安全 | 多处 `as unknown as typeof fetch`，违反仓库规则 | P2 | S | open |
| CAL-S5-012 | tool-literature/src/runtime/connectors/*.ts | 边界/存储 | `extra` 携带整条原始记录并进入持久化日志 | P2 | S | open |
| CAL-S5-013 | tool-literature/src/tool/paper-download.ts:400-408 | 契约/文档 | 称 pdfUrl 跳过解析，实际仍要求 db 与 id | P3 | S | fixed（#1263） |
| CAL-S5-014 | tool-literature/src/tool/source-error.ts:16-30 | 错误处理 | 用文本正则判别限流 | P3 | M | accepted（见 P3 台账） |
| CAL-S5-015 | tool-literature/src/runtime/connectors/openalex.ts:67,104 | 正确性 | DOI URL 作为 id 时下载路径 404 | P3 | S | accepted（见 P3 台账） |
| CAL-S5-016 | tool-literature/src/tool/paper-search.ts:123,147 | 一致性 | 同一 db 参数 download trim、search 不 trim | P3 | S | accepted（见 P3 台账） |
| CAL-S5-017 | tool-literature/src/runtime/http.ts:52-67 | 错误类型 | `LiteratureHttpError` 未导出且非 HarnessError | P3 | M | accepted（见 P3 台账） |
| CAL-S5-018 | tool-literature/src/runtime/http.ts:197-207,295-300 | 资源/并发 | 缓存不查 abort；预约不回滚；host 条目只增不删 | P3 | M | accepted（见 P3 台账） |
| CAL-S5-019 | tool-literature/src/runtime/http.ts:74 | 文档/常量 | UA 版本过期；注释与方法不符 | P3 | S | fixed（#1263） |
| CAL-S5-020 | tool-literature/src/runtime/connectors/arxiv.ts:121 | 正确性(边界) | 无 id 时产出 `https://arxiv.org/abs/` | P3 | S | accepted（见 P3 台账） |
| CAL-S5-021 | tool-literature/tests/paper-download.spec.ts:11,53-55 | 测试真实性 | 生产用 EgoExtractor，测试注入 BrowserUseExtractor | P3 | S | fixed（#1263） |
| CAL-S5-022 | tool-literature/tests/paper-download.spec.ts:583-587 | 断言强度 | 只断言 isError；并发只证上界 | P3 | S | fixed（#1263） |
| CAL-S5-023 | tool-literature/tests/ | 测试缺口 | 限速、POST 重试、缓存键、DOI 往返未覆盖 | P3 | M | accepted（见 P3 台账） |
| CAL-S5-024 | tool-literature/tests/ | 测试可维护性 | `jsonResponse` 四处重复，临时目录样板重复 | P3 | M | fixed（部分 accepted，#1263） |
| CAL-S5-025 | tool-literature/src/runtime/connectors/*.ts | 重复 | 四个 `toHit` 重复拼接与兜底 | P3 | S | accepted（见 P3 台账） |
| CAL-S5-026 | tool-literature/src/runtime/connectors/openalex.ts:84 | 配置边界 | 连接器直接读 `process.env`，绕过 Config | P3 | S | accepted（见 P3 台账） |
| CAL-S5-027 | tool-literature/src/runtime/shared/text.ts:103-105 | 类型安全 | `raw()` 未校验断言且把同一引用放进 extra | P3 | S | accepted（见 P3 台账） |
| CAL-S5-028 | tool-literature/src/network-fetch.ts:62,68,115 | 参数校验 | `maxRetries: NaN` 被当成网络失败 | P3 | S | accepted（见 P3 台账） |
| CAL-S5-029 | tool-literature/src/network-fetch.ts:56-94 | 重试正确性 | 重试复用已消费 body 的 Request | P3 | S | accepted（见 P3 台账） |
| REG-001 | reports/patent-authority-metrics.{json,md} | 门禁副作用 | `patent-authority-metrics` 运行即改写受版本管理的报告；已提交副本的规则行号已漂移 | P3 | S | fixed-by-wave |

## W2 批次（patent-core，第一轮 src 深审）

完整索引见 `reports/patent-quality-w2-core.md`（P2 54 条、P3 75 条）。本节登记 P0/P1。

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W2-S1-001 | atoms/handlers/builtin/adversary-model.ts、notice.ts | 契约/静默错误 | `response_plan` 是 Markdown，消费方按 JSON 数组读，对抗审查确定性空跑 | P0 | M | **fixed** |
| W2-S5-001 | scripts/verify-patent-core-exports.ts:130 | 门禁失效 | 任一消费者 `export *` 即让名字维度恒真 | P0 | S | **fixed** |
| W2-S5-002 | novelty/numeric-range.ts（normalizeWrittenUnit） | 规则结论错误 | `5G`/`3D`/`3M` 折成 `g`/`d`/`m`，可与真实区间重叠 | P0 | S | **fixed** |
| W2-S1-002 | atoms/handlers/builtin/search.ts:199,296；prior-art-filter.ts:101-109 | 状态生命周期 | 调用方 `prior_art` 被声明为输出，回退清理后永久丢失 | P1 | M | fixed（W1） |
| W2-S2-001 | graph/checkpoint.ts:208；patent-workflow-run.ts:1388 | 持久化标识 | 检查点按 graph-step 命名，跨运行覆盖，旧 id resume 载入他次运行 | P1 | M | fixed（W1） |
| W2-S3-008 | draft/assemble-disclosure.ts:108,232-245 | 契约完整性 | 读 camelCase 键而生产方写 snake_case：摘要附图号与 patentType 丢失 | P1 | S | fixed（W1） |
| W2R2-S1-012 | tests/adversary-branches.spec.ts:201-230 | 覆盖错觉 | 两个合并/保留用例只断言 `toBeDefined` | P1 | M | fixed（W3） |
| W2R2-S3-001 | tests/adversary-model.spec.ts:231-250 | 断言强度 | handler 全流程只断言类型，内容零约束 | P1 | S | fixed（W3） |
| W2R2-S3-002 | tests/adversary-model.spec.ts:424-437 | 恒真断言 | 断言检查的字符串在 src 中不存在 | P1 | S | fixed（W3） |
| W2R2-S4-001 | tests/graph/domains.spec.ts:116 | 覆盖错觉 | 全图用例只断言最终报告，未验证各节点执行 | P1 | S | fixed（W3） |
| W2R2-S5-001 | tests/enablement-report-atom.spec.ts:88-90 | 恒真断言 | `toContain('')` 恒真，后续记录 anchor 未验证 | P1 | S | fixed（W3） |
| W2R2-S5-002 | tests/atoms-reasoning-drafting.spec.ts:33-43 | 固化错误行为 | 缺 feature 的低分项被过滤，反馈误报「全部充分」 | P1 | S | fixed（W3） |
| W2R2-S5-004 | tests/checker.spec.ts:141-186 | 关键失败方向未覆盖 | 空关键词死循环、缺 requiredElements 静默通过未守护 | P1 | M | fixed（W3） |

## W3 批次（集成包，第一轮 src 深审）

完整索引见 `reports/patent-quality-w3-integrations.md`（源码轮 P2 45 条、P3 64 条；测试轮 70 条见该文件第 6 节）。本节登记 P0/P1。

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W3R1-S2-DL-01 | patent-deadline/src/deadline-entries.ts:330-334,655-659 | 法律结论错误 | 专利权期限届满日走通用顺延；指南第五部分第九章 4.1 明写「遇节假日不顺延」 | P0 | S | **fixed** |
| W3R1-S4-001 | patent-filing/src/filing/case-dir.ts:32-33 | 路径穿越 | 配置工作根时 `case_id` 未经校验拼到根后，读写可越出案卷根 | P0 | S | **fixed** |
| W3R1-S4-002 | patent-filing/src/filing/delivery-verification.ts:136-161 | 门禁假通过 | error 门禁排除 `not-assessed`、不读 `verified.issues`、不查 `manualReview` | P0 | S | **fixed** |
| W3R1-S1-PR-01 | patent-rule/src/index.ts:601-605 | 门禁失效 | 输出门禁只判工具结果路径，渲染正文的关键词规则恒不命中（上调自 P1） | P0 | S | **fixed** |
| W3R1-S3-001 | patent-document/src/document/renderPatentDocument.ts:198 | 文书结构 | 固定页表单不折叠空续页，交付件恒多一页空白 | P1 | M | fixed（W2） |
| W3R1-S3-002 | patent-document/src/document/pdfPageNumbers.ts:47,52-58 | 载体不一致 | 表单模板自带空白页码与渲染器盖章的 `N/M` 并存 | P1 | S | fixed（W2） |
| W3R1-S4-003 | patent-data/src/patsnap-receipt.ts:106-135 | 静默错误 | `status:true` 但 `data` 缺失时整批报「未返回该号」 | P1 | S | fixed（W1） |
| W3R1-S4-004 | patent-data/src/cnipr-receipt.ts:388-425 | 静默错误 | 页面文本未取到时产出零记录成功条目；消费方不读 `item.error` | P1 | S | fixed（W1） |
| W3R1-S4-005 | patent-data/src/patent-cache.ts:43-70 | 并发契约 | in-flight 合并共享第一个调用方的取消与期限 | P1 | M | fixed（W2） |
| W3R1-S4-006 | patent-filing/src/filing/engine.ts:63-64,300-303 | 结果边界 | 引擎失败消息内联最多 4 MB stdout/stderr | P1 | S | fixed（W2） |
| W3R2-S1-01 | patent-document/tests/invalidation-grounds-render.spec.ts:92；grounds-section.spec.ts:27-31 | 固化缺陷 | 畸形法律标题「不具备不清楚」「不具备修改超范围」被写成精确期望 | P1 | S | fixed（W3） |
| W3R2-S2-01 | patent-rule/tests/warn-context.e2e.ts:30-82 | 门禁失效 | 本包唯一真组合测试不在任何活跃 CI 车道执行 | P1 | M | fixed（W3） |
| W3R2-S4-01 | patent-knowledge/tests/case-law-search.spec.ts:143,149 | 恒真断言 | LIKE/prefix 的「排除法条行」只断言从未插入的 `d5`，真正该排除的 `d6` 无断言 | P1 | S | fixed（W3） |

## W4 批次（patent-tools 前半，第一轮 src 深审）

完整索引见 `reports/patent-quality-w4-tools.md`（源码轮 P2 36 条、P3 74 条；测试轮另见该文件第 6 节）。本节登记 P0/P1。

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W4R1-S1-01 | patent-tools/src/tool/internal/workflow-helpers.ts:112-140；wiring.ts:491,546,556,727 | 路径穿越 | 模型入参 `caseId` 未受限地进入文件路径；工作流/审批/response_diff 均可写到案卷根外，`response_diff` 可读任意 `artifacts/` | P0 | M | **fixed** |
| W4R1-S2-01 | patent-rule/assets/rules/patent/current-law.yaml:46；mady-gap-rules.yaml:386 | 法律结论错误 | 等同认定依据写成「法释〔2009〕20 号第 17 条（2016 修正）」；现行依据是（2020 年第三次修正）第 13 条，第 17 条是诉讼时效 | P0 | S | **fixed** |
| W4R1-S3-02 | patent-tools/src/atoms/response-check.ts:394 | 门禁失效 | 通知书解析成功但零驳回理由时 PR-OA-008/009 静默通过，报告同时写「无从对照」（上调自 P1） | P0 | S | **fixed** |
| W4R1-S1-02 | patent-tools/src/tool/internal/invalidity-json.ts:123-159 | 法律结论完整性 | `ClaimRefIssue` 五元闭集缺 `reference-range`，区间引用缺陷被丢弃，报告可写「未检出」 | P1 | S | fixed（W1） |
| W4R1-S2-02 | patent-rule/assets/rules/patent/nuo-compliance-enforceable.yaml:7-34,35-49；nuo-patent-law.yaml:43-58,297-316 | 来源缺失 | 4 条规则无 `legalBasis`，`suggestBasisKind(undefined)` 返回 `practice-note`，门禁静默放行 | P1 | S | fixed（W1） |
| W4R1-S2-03 | patent-rule/assets/rules/**/*.yaml（163 条） | 可追溯性 | 全部规则无有效期字段；2026 版指南已改 6 节，无法机器判定是否现行 | P1 | M | fixed（W2） |
| W4R1-S2-04 | nuo-compliance-enforceable.yaml:35-49；activation-overrides.yaml:321-325 | 死规则 | `CON-COMP-0104` 语义反转 + 恒真前提，正常路径永不生效；补丁缺失时恢复 block 会误拦 | P1 | S | fixed（W1） |
| W4R1-S2-05 | patent-tools/src/tool/rule-check.ts:217-226,348-350 | 静默降级 | `rule_check` 丢弃 full/电气/域包的全部加载警告 | P1 | S | fixed（W2） |
| W4R1-S2-06 | patent-rule/assets/rules/patent/synonyms.yaml:1-4；patent-core/src/rule/synonym-engine.ts:69-85 | 资产零生效 | 46 组同义词与唯一 `synonym_match` 规则关键词无一相交；文件头声明与实现相反 | P1 | S | fixed（W1） |
| W4R1-S2-07 | patent-tools/src/tool/rule-check.ts:101-106；patent-rule/src/rule-pack.ts:53-59 | 可达性 | `domains/legal` 5 条无 scope 永不可达；`patent-electrical`=9 条 vs `patent-chemical`=127 条 | P1 | M | fixed（W2） |
| W4R1-S2-08 | nuo-patent-examination-rules.yaml EX-SEL-001/002/003 等 60 条 | 误报 | 单元素 `structural` 规则以「缺失 X」表达禁令，对未提「智力活动」的文本报 critical | P1 | M | fixed（W2） |
| W4R1-S3-01 | patent-tools/src/atoms/legal-gaps.ts:795 | 门禁语义 | `legal_gaps_passed` 对 block 级「未评估」fail-open；账本显示 ✅「法条缺口无阻断项」 | P1 | M | fixed（W1） |
| W4R1-S3-10 | patent-tools/src/atoms/legal-gaps.ts:269,320 | 法律依据 | 证据审查引指南 4.3.2（专利权人举证），应为 4.3.1；claim-lint 漏引细则第二十五条 | P1 | S | fixed（W1） |
| W4R1-S4-01 | patent-tools/src/figure/numeral-store.ts:348-351,364-389,277-303 | 数据完整性 | 显式号与 `preferred` 不查 `reserved`；`mergeScope` 不查跨 componentId 唯一性 → 两部件同号 | P1 | M | fixed（W2） |
| W4R1-S4-02 | patent-tools/src/figure/figure-description.ts:27 | 法律文书 | 硬编码「本发明实施例提供的」；实用新型附图说明与正文术语矛盾 | P1 | S | fixed（W2） |
| W4R1-S4-03 | patent-tools/src/figure/hierarchy-check.ts:48-51,66-70 | 错误结论 | 正则把「根据权利要求1所述的装置10」读成层级声明，误报并要求改正确的权利要求 | P1 | S | fixed（W2） |
| W4R2-S2-01 | patent-tools/src/figure/verification.ts:305-327；patent-filing/src/filing/delivery-verification.ts:155-160 | 门禁假通过 | 记录与重算一致的 `failed` 检查不产生 issue，最终交付放行已知不合格的图 | P0 | S | **fixed** |
| W4R2-S1-01 | patent-tools/src/tool/internal/workflow-helpers.ts:115-120 | 路径解析 | 绝对 `workbenchCaseRoot` 用 `join` 拼到 cwd 下；四个工具只有 `response_diff` 有工具级拒绝用例 | P1 | S | **fixed** |
| W4R2-S1-02 | patent-tools/src/tool/patent-pdf-download-transfer.ts:99 | 结果边界 | PDF body 读取无期限，测试只覆盖「响应前挂起」 | P1 | M | fixed（W2） |
| W4R2-S1-04 | patent-tools/tests/patent-pdf-download-channel.spec.ts:177-198 | flaky（待核） | 固定等 20 ms 断言服务已激活，CI 负载下可能偶发 | P1 | S | fixed（W2） |
| W4R2-S2-02 | patent-tools/src/figure/verification.ts:119-124 | 判据不同源 | 写盘侧读 `textClearanceMm`、复核侧没有该选项；v1 选项用例取默认值无判别力 | P1 | S | fixed（W1） |
| W4R2-S3-02 | patent-tools/src/atoms/eligibility.ts:784-788 | 门禁语义 | `needs-review` 只写 warn 违规、不写 pending，聚合门禁把「需人工复核」判为通过 | P1 | M | fixed（W1） |
| W4R2-S4-02 | patent-tools/tests/numeral-store.spec.ts:496-513 | 恒真/覆盖错觉 | 标号唯一性不变量完全缺失；夹具自己写了两个 `numeral:'10'` 并让断言通过 | P1 | S | fixed（W2） |
| W4R2-S4-03 | patent-tools/tests/numeral-store.spec.ts:515-521 | 覆盖错觉 | `reserved` 只对自动分配有测试，显式/preferred 绕过后无防线 | P1 | S | fixed（W2） |
| W4R2-S4-04 | patent-tools/tests/figure-hierarchy-check.spec.ts:49-52 | 覆盖错觉 | 用例名承诺「权利要求序号不参与判定」，实际靠节点过滤，误报无防线 | P1 | S | fixed（W2） |

> 测试轮与源码轮同条的合并：`W4R2-S3-01` = `W4R1-S3-01`；`W4R2-S3-03` = `W4R1-S3-11`（由 P2 升 P1）；`W4R2-S4-01` = `W4R1-S4-02`；`W4R2-S2-02`/`S2-03`/`S4-02`/`S4-03`/`S4-04` 分别是源码对应条目的测试侧缺口。

## W5 批次（patent-tools 后半，第一轮 src 深审）

完整索引见 `reports/patent-quality-w5-tools.md`（源码轮 176 条：P0 4 / P1 24 / P2 75 / P3 73；测试轮 129 条：P0 0 / P1 19 / P2 48 / P3 62）。本节登记 P0/P1。基线：W4 记录提交。

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W5-S1-01 | patent-tools/src/figure/pdir/artifact-build.ts:198-210；src/tool/build-pdir-figure-artifact.ts:325 | 门禁失效 | `PdirIssue.severity: 'blocking'` 无人执行，矛盾数据可随 artifact 交付 | P0 | S | **fixed** |
| W5-S2-01 | patent-tools/src/figure/solver/providers/common.ts:270-278；src/figure/annotation/render.ts | 无效产物 | 外观设计 `raw` 图元只映射外框，PDIR 交付图无设计内容 | P0 | S | **fixed** |
| W5-S4-01 | patent-tools/src/tool/patent-workflow.ts:232；src/tool/patent-workflow-run.ts:1390 | 路径穿越 | W4 修复残余：recap 与 graph 未传 `workRoot`，案号可越出案卷根 | P0 | S | **fixed** |
| W5-S5-01 | patent-tools/src/tool/figure-panels.ts:265 | 门禁失效 | panels 恒 `check:false`，`failOnRenderFindings` 对面板静默失效 | P0 | S | **fixed** |
| W5-S1-02 | patent-tools/src/figure/pdir/electrical-mechanical.ts:391,507,294 | 契约违背 | reader 宽、payload schema 严；投影拒绝编译器自己的输出 | P1 | S | fixed（W2） |
| W5-S1-03 | patent-tools/src/figure/pdir/appearance-escape.ts:155,266-273 | 错误交付 | 第三角请求只记 advisory，PDIR 按第一角输出，镜向错误 | P1 | S | fixed（W2） |
| W5-S2-02 | patent-tools/src/figure/solver/providers/common.ts:377-383 | 证据丢失 | `terminalFindings` 在 PDIR 映射时整体丢弃 | P1 | M | fixed（W2） |
| W5-S2-03 | patent-tools/src/figure/annotation-check.ts:273-296,305-313 | 门禁失效 | 隐式锚点被遮挡仍判 `passed` | P1 | S | fixed（W1） |
| W5-S2-04 | patent-tools/src/figure/annotation/bridge.ts:275-287 | 错误坐标 | `positionHintMm` 指代不一致，带引线标注整组偏移 | P1 | M | fixed（W2） |
| W5-S2-05 | patent-tools/src/figure/annotation/bridge.ts:409-427 | 数据损坏 | 一次补丁改两个视图追加同 id 标注 | P1 | S | fixed（W2） |
| W5-S2-06 | patent-tools/src/figure/solver/providers/graphviz.ts:77-97 | 无效产物 | 贝塞尔补尾输出 4 参数 `C`，该边从量测中消失 | P1 | S | fixed（W2） |
| W5-S2-07 | patent-tools/src/figure/solver/providers/{circuit,plot,sequence,appearance,graphviz}.ts | 功能死局 | 非剖视 `view_name` 标注无图元，带图名图必然验收失败 | P1 | L | fixed（W2） |
| W5-S3-01 | patent-tools/src/figure/section-diagram.ts:532-533 | 资源耗尽 | `spacingMm` 无下界/总量上限，可产生 1e8 次循环 | P1 | S | fixed（W2） |
| W5-S4-02 | patent-tools/src/tool/patent-workflow-run.ts:1405-1424 | 状态注入 | 恢复检查点不校验 `graphId`，跨图恢复可注入外来状态 | P1 | S | fixed（W1） |
| W5-S4-03 | patent-tools/src/tool/patent-workflow-run.ts:929-948 | 结果边界 | 取消丢运行记录与恢复点，裸 `WorkflowError` 逃出 | P1 | M | fixed（W2） |
| W5-S4-04 | patent-tools/src/tool/patent-workflow.ts:231-244 | 门禁失效（近 P0） | recap 把审批门当普通阶段，模型自报文本即可 `completed` | P1 | S | fixed（2026-12-09 移除 recap 工具） |
| W5-S5-02 | patent-tools/src/tool/figure-panels.ts:303,310 | 交付文本 | 面板合并标号表不去重，共享组件重复列举 | P1 | S | fixed（W2） |
| W5-S5-03 | patent-tools/src/tool/generate-structure-figure.ts:315-344 | 错误交付 | 复用键漏 `rotate_deg`/`figure_count`，FIG.1 缺图号 | P1 | S | fixed（W2） |
| W5-S7-01 | patent-tools/src/tool/matter-log-append.ts:241-254,397 | 留档断链 | 空白/`—` 产物路径通过校验，条目解析器看不见 | P1 | S | fixed（W2） |
| W5-S7-02 | patent-tools/src/tool/patent-search.ts:401-410；patent-metadata.ts:458-464；patent-legal-status.ts:287-331 | 取消语义 | 取消未映射 `tool_aborted`；legal-status 写成逐篇 `UNKNOWN` | P1 | S | fixed（W2） |
| W5-S7-03 | patent-tools/src/tool/response-diff.ts:47,124-127；amendment-reserve.ts:233-275 | 法律门禁 | A33 的报告者都不进判定通道，正文缺段即「不适用→通过」 | P1 | M | fixed（W1） |
| W5-S6-01 | patent-tools/src/tool/spec-chemical.ts:54,117-126 | 法律结论错误 | 「制备/制造/合成 + 治疗…方法」被误判为疾病治疗方法 | P1 | S | fixed（W1） |
| W5-S6-02 | patent-tools/src/tool/spec-figure-marks.ts:58,96-134,372-403 | 假 error | 并列图号「图1、图2」「图1和图2」导致名称缺失/计数错误与连锁报错 | P1 | S | fixed（W2） |
| W5-S6-03 | patent-tools/src/tool/spec-numeric.ts:76-94；validate-specification.ts:258-280 | 假 error | 端点检查覆盖背景技术引用，且固定标注「具体实施方式」 | P1 | M | fixed（W2） |
| W5-S6-04 | patent-tools/src/tool/spec-claim-coverage.ts:15-16,50-96 | 门禁失效 | 特征只抽「所述X」，本包 draft_claims 权要使 A26.4 覆盖永不触发（M 超时盒，按计划降 P1） | P1 | M | fixed（W1） |
| W5-S6-05 | patent-tools/src/tool/spec-blocks.ts:68,121-124；draft-specification.ts:150-195 | 往返失败 | draft 原样搬运 Markdown 标题，validate 判为规定外标题 | P1 | S | fixed（W2） |
| W5-S6-06 | patent-tools/src/tool/spec-figure-marks.ts:166-173,211-222 | 假 error | 悬空标号只看识图结果，不读权威标号表 | P1 | M | fixed（W2） |
| W5-S6-07 | patent-tools/src/tool/draft-specification.ts:219-227；spec-abstract.ts:36-44 | 往返失败 | 交底书裸标号进入摘要，摘要触发 abstract_mark_parentheses | P1 | S | fixed（W2） |

### 测试轮 P1（19 条）

| ID | 文件:行 | 类别 | 症状 | 严重度 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W5-U1-01 | patent-tools/tests/figure-pdir-electrical-mechanical.spec.ts:532,828 | 断言失效 | 负向表第三列期望文本被当 `expect` 提示传入，29 行只断言错误类 | P1 | S | fixed（W3） |
| W5-U1-02 | patent-tools/tests/figure-pdir-evidence-supply.spec.ts:151-152 | 固化缺陷 | 证据回退被断言成 `missing=[]`，把 W5-S1-12 钉成「齐全」 | P1 | S | fixed（W3） |
| W5-U2-01 | patent-tools/tests/figure-solver-providers.spec.ts:382-396 | 缺口 | 剖视端子失败在 solver/PDIR 层零断言 | P1 | M | fixed（W3） |
| W5-U2-02 | patent-tools/tests/figure-annotation-bridge.spec.ts:453-476 | 固化缺陷 | `view_name` 标注无图元被断言成功，不调用 `buildAnnotationCheck` | P1 | M | fixed（W2） |
| W5-U2-03 | patent-tools/tests/figure-solver-graphviz.spec.ts:565-584 | 固化缺陷 | 5 点贝塞尔只断言 `.not.toThrow()`，产出非法 4 参数 `C` | P1 | S | fixed（W2） |
| W5-U2-04 | patent-tools/tests/figure-annotation-bridge.spec.ts:89-140,246-290 | 夹具失真 | move 夹具是手搓 component-target，真实编译器不产出，核心路径不可达 | P1 | M | fixed（W3） |
| W5-U3-01 | patent-tools/tests/render-check-gate.spec.ts:74-85,148-166 | 固化缺陷 | `not_assessed` 返回 `checkedSvgSha256`、strict 不阻断被钉成期望 | P1 | M | fixed（W3） |
| W5-U3-02 | patent-tools/tests/figure-submission.spec.ts:284-296 | 覆盖错觉 | 重复落版只断 metadata 一枚，双可见「图1」被当通过 | P1 | S | fixed（W3） |
| W5-U3-03 | patent-tools/tests/figure-submission-sheet.spec.ts:293-345 | 固化缺陷 | `paperGapMinMm` 无生产调用方，却被测试与 README 测成已生效 | P1 | S | fixed（W3） |
| W5-U4-01 | patent-tools/tests/figure-generate-tool.spec.ts:1194-1298 | 缺口 | panels 无 strict 阻断用例，只证明「记录了复核」 | P1 | S | **fixed**（收尾补测） |
| W5-U4-02 | patent-tools/tests/figure-generate-tool.spec.ts:1203-1238 | 缺口 | 跨面板共享组件 id 零覆盖，合并标号不去重不可见 | P1 | S | fixed（W2） |
| W5-U4-03 | patent-tools/tests/structure-figure-tool.spec.ts:1823-2074 | 缺口 | 复用失效集绕开 `rotate_deg`/`figure_count` | P1 | S | fixed（W2） |
| W5-U4-04 | patent-tools/tests/figure-generate-tool.spec.ts:1718,1751,1909 | 缺口 | 全链成功/回退的 `checkedSvgs` 语义无断言 | P1 | S | fixed（W3） |
| W5-U5-01 | patent-tools/tests/patent-workflow-run.spec.ts（无对应用例） | 缺口 | 跨图恢复零用例，`graphId` 不校验无防线 | P1 | S | fixed（W3） |
| W5-U5-02 | patent-tools/tests/patent-workflow-run.spec.ts:555-569 | 固化缺陷 | 取消用例把「killed ⇒ 无 result」写成契约，不查运行记录 | P1 | M | fixed（W2） |
| W5-U6-01 | patent-tools/tests/validate-specification.spec.ts:186-192,635-649 | 缺口 | `draftClaims()` 产物从未进入 `validateSpecification`，A26.4 失效不可见 | P1 | S | fixed（W1） |
| W5-U6-02 | patent-tools/tests/spec-abstract.spec.ts；drafting-engine.spec.ts | 缺口 | `composeAbstract` 与 `checkAbstract` 从不组合，摘要往返无证据 | P1 | S | fixed（W2） |
| W5-U7-01 | patent-tools/tests/loader-composition.spec.ts:250-269 | 死断言 | 用 `patents: []` 参数校验冒充「PDF 通道已接线」 | P1 | S | fixed（W3） |
| W5-U7-02 | patent-tools/tests/matter-log-append.spec.ts:134-154 | 缺口 | 空白产物路径无反例，W5-S7-01 断链零回归保护 | P1 | S | fixed（W2） |

## W6 批次（合规门禁、工作流、团队、资产与文档）

范围与派单口径见 `reports/patent-quality-w6-scope.md`（268 文件 / 58,249 行）；完整记录见 `reports/patent-quality-w6-compliance.md`。

### W6 P0（全部当天修复）


| ID | 位置 | 症状 | 修复 | 验证 |
|---|---|---|---|---|
| W6-S10-001 | `docs/patent-mode-design.md:245,296,318,375` | 设计稿把 docx 交付写在 officecli/document-processing 通道，绕开只挂在 `render_patent_document`/`build_patent_filing` 上的 `deliveryGate` | 四处改为 `render_patent_document`（html/pdf）/ `build_patent_filing`，officecli 只留 tracked-changes 修订 | `verify-md-links` 4407 文件通过 |
| W6-S10-002 | `docs/patent-mode-design.md:453` | 承诺未转录条目的引用「不放行」，实际默认 `warn` 且交付证据只要求 `findings` 非空 | 改述为默认 warn，写明阻断归属（`law_verify` block 级策略、人设纪律 3、`patent-fact-check`） | 同上 |
| W6-S2-01 | `scripts/verify-patent-document-output.ts:76-88` | 模板根/全部样例消失或新增无样例模板时打印「0 份文书通过」并 exit 0 | 新增 `templateCorpusProblems()`：根缺失、目录缺 `example.html`、样例集为空三者均 exit 1 | 新增 3 例（缺根/缺样例/完整）；门禁实跑通过 |
| W6-S2-02 | `scripts/verify-patent-rule-alignment.ts:726-729` | `corrections[].sourceAbsent.dir` 消失时 `walkText` 返回空集，勘误锁静默失效 | 目录不存在改为一条点名问题 | 新增负向用例；门禁实跑通过 |
| W6-S3-02 | `scripts/patent-authority-metrics.ts:446-469` | `catch { return }` 把读不到的目录读成空集，覆盖门禁只要求 `unresolved === 0` → 假通过 | 读不到即抛错并点名目录；新增 100 文件下限 | 新增空目录负例；`verify-patent-law-coverage` 通过 |
| W6-S3-03 | `scripts/patent-authority-metrics.ts:721-727` | 全部载体 `unavailable` 时仍打印「哈希全部一致」 | 第三态「哈希未校验：N 个载体不可用」 | spec 23 例通过 |
| W6-S4-01 | `packages/patent/patent-tools/src/tool/patent-workflow.ts:234` | recap 与 run 同 runId，recap 覆盖暂停运行的恢复点，续跑静默整次重跑 | recap 写 `<base>__recap` | 新增「暂停记录跨 recap 不被覆盖」用例 |
| W6-S4-07 / W6-S9-02 | `packages/bundle/web-app/presets/patent.patch.yml:475-544` | 7 条交付证据只核 `ok`+`manifestId`，被拒/暂停/降级运行可照常渲染成交付件 | 7 条证据各加 `completed: true` | `patent-preset.spec.ts` 同步断言；39 例通过 |
| W6-S9-01 | `skills/patent/patent-oa-response/SKILL.md:12`；`patent-invalidation-defense/SKILL.md:12` | 技能教模型传 `schedule_create` 不存在的 `at`，漏掉必填 `rrule`/`target` | 改为 `DTSTART;TZID=…` + `RRULE:FREQ=DAILY;COUNT=1` 一次性规则，写明 `target` 取值 | `verify-preset-tool-refs` 通过 |
| W6-SELF-01 | `snapshots/session/patent-oa-chain/session.v4.jsonl` | 模型可见输出新增 `response_plan_entries` 未重录，snapshot 车道在分支上必红 | `DSH_SNAPSHOT=refresh` 重录 | 11 个专利场景 replay 全绿 |
| W6-SELF-02 | `reports/patent-quality-*.md` | 审计报告用裸 commit hash 指名提交，`verify-repository-references` 红 | 改为按提交主题指代 | `test:docs` 30/30 通过 |
| W6-SELF-03 | `docs/TECH_DEBT.md` | W4/W5 修复使三个文件越过裁定上限/800 行，计数器与门禁不一致 | 同步计数（122/19）、两处上限与新增 `workflow-helpers.ts` 裁定 | `verify-tech-debt-counters` 通过 |

### W6 P1（17 条，已重排）

| ID | 文件:行 | 类别 | 症状 | 级别 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W6-S1-01 | `scripts/patent-oas-gate-core.ts:1557,1782,1873` | 测量完整性 | 回归比较不校验 `runsPerCase`，N=1 记录可与 N=3 基线比较，噪声容限静默退化；`--accept` 亦可用更少运行覆盖基线 | P1 | S | fixed（W2） |
| W6-S1-02 | `scripts/patent-oas-run-core.ts:856-870` | 证据正确性 | 复用 `--work-dir` 时 round 1 不清空目录，agent 未落产物会读到上次证据并「成功」打分 | P1 | XS | fixed（W2） |
| W6-S3-01 | `reports/patent-authority-metrics.{json,md}` | 证据一致性 | 已提交副本与重新生成内容不一致，`--check` 必红且无门禁消费 | P1 | S | fixed（W6） |
| W6-S4-02 | `patent-core/src/graph/checkpoint.ts:191-225` | 恢复身份 | 图检查点恢复不比较 `graphId`，异构 checkpoint 可静默驱动另一张图 | P1 | S | fixed（W1） |
| W6-S4-03 | `patent-workflow/src/workflow.ts:337,647,673-727` | 契约 | 取消以抛错结束，已完成阶段的付费产出与恢复点一并丢弃（既有契约） | P1 | S/M | fixed（W2） |
| W6-S4-05 | `patent-workflow/src/workflow.ts:202-231` | 证据可审计 | 续跑用新 `input` 配旧上游产出，证据账本与新摘要矛盾且不报错 | P1 | S | fixed（W1） |
| W6-S4-06 | `patent-tools/src/tool/internal/workflow-helpers.ts:351-358` | 成本 | 恢复点仅在 `approvalGrants` 非空时读取，而 preset 拒绝 `approveStageIds`：生产配置下恢复协议是死代码 | P1 | S | fixed（2026-12-09 新增 resumePaused） |
| W6-S5-01 | `patent-workflow/src/artifacts/review.ts:58-62`；`presets/patent.patch.yml:319-323` | 安全边界 | 配了 `figureApprovalIssuer` 而无 `figureApprovalKey` 时 receipt 不验签，模型可自造附图审批 | P1 | M | fixed（W1） |
| W6-S5-02 | `patent-workflow/src/workflow.ts:337,722-727` | 恢复 | 取消后无运行记录/恢复点，长链已计费阶段作废（与 S4-03 同源） | P1 | S | fixed（W2） |
| W6-S7-01 / W6-S8-01 | `patent-teams/src/members.ts:81-103`；`task-ops.ts:619-659` | 门禁执行点 | 成员持 `write`/`edit`/`bash` 且状态目录在 workspace 内，可直接改 `team.json` 绕过 attempt 能力与质量门禁；测试还把该能力面钉成契约 | P1 | M | fixed（2026-12-09 状态根移出 workspace） |
| W6-S11-01 | `docs/persistence-changes/2026-11-22-v023-alpha1-sync.md:30`；`2026-11-24-session-auto-resume-source.md:30` | 跨域门禁 | 两记录对 4 个根声明同一 `previous`，`verify-persistence-changes` 报 fork、`doc-sync` 红；分支起点即存在 | P1 | S | fixed（2026-12-12 复核：两条记录已形成链，`verify-persistence-changes` 通过，91 roots / 65 records） |
| W6-S11-03 | `patent-workflow/src/workflow-store.ts:209-278` | 持久化契约 | `parseWorkflowRunResult` 不读 `planId`，载入即丢 | P1 | S | fixed（W6） |
| W6-S11-04 | `patent-teams/src/event-types.ts:62,87` | 持久化契约 | 落盘事件 `status` 声明为裸 `string`（同包已有闭集），增删状态值不改 digest、不触发登记 | P1 | S/M | fixed（W2） |
| W6-S12-02 | `snapshots/session/patent-oa-chain/` | 回归基线 | 「暂停记录不被 recap 覆盖」在语料里零落点 | P1 | M | fixed（W3；前提消失：recap 工具已移除） |
| W6-S12-03 | `snapshots/session/patent-oa-chain/cordis.yml` | 组合同源 | 审批门只钉「开关关闭」一侧，出厂 `approveStageGates: true` 形态零覆盖 | P1 | M | fixed（W3，新增 `patent-oa-approval` 快照） |
| W6-S12-04 | `snapshots/session/patent-oa-response/session.v4.jsonl:22` | 门禁语义 | recap 由模型自报「已人工确认」把审批门判完成，被钉成期望 | P1 | S/M | fixed（2026-12-09 移除 recap 工具） |

另修 P1：

- W6-S3-01：已提交的度量报告在基线上即与重新生成内容不一致（`--check` 必红）——重生成并提交，`--check` 与覆盖门禁均通过。
- W6-S11-03：`parseWorkflowRunResult` 不读 `planId`，磁盘有而载入即丢——`patent-core` 新增 `parsePlanId()` 并补往返用例。
- W6-S11-02：持久化目录因 alpha.4 合并后未重生成而 stale（仅 1 行源码行号）——重生成，`verify-persistence-catalog` 通过。

## W7 批次（收尾复核中由主 agent 独立发现）

| ID | 位置 | 类别 | 症状 | 级别 | 工作量 | 状态 |
|---|---|---|---|---|---|---|
| W7-01 | `patent-tools/src/tool/patent-flexible-plan.ts:247`；`patent-core/src/persist-utils.ts:115-117` | 路径穿越（P0 修复残留） | `flexible_plan` 的计划存储不接收 `workRoot`；且 `JsonFileStore.save` 先 `mkdir` 再校验 id，逃逸案号会在案卷根外建目录（随后文件名被拒，无内容写入） | P1 | S | fixed（W7） |
| W7-02 | `patent-tools/src/figure/solver/providers/common.ts:270-278` | 功能缺口（P0 关闭口径） | 外观设计 PDIR 的 P0（W5-S2-01）以「prepare 阶段拒绝 appearance」关闭，`raw` 图元仍只映射外框；「恢复外观设计 PDIR 通路」未单独登记 | P1 | M | fixed（W2-34，接受 raw 原样嵌入；`figure-pdir-artifact-build.spec.ts` 断言片段进入成品 SVG） |
| W7-03 | `patent-rule/src/index.ts:407`；`patent-core/tests/atoms-notice.spec.ts:139`；`patent-filing/tests/delivery-verification.spec.ts:287` | 门禁红 | `pnpm run lint` 报 3 处 `no-unsafe-assignment`：`Object()` 读取未知入参、`expect.any/stringContaining` 进入对象字面量 | P0 | S | fixed（W7） |
| W7-04 | `docs/patent-mode-design.md:68` | 文档漂移（W6-S10-001 残留） | §2.2 复用清单仍把 officecli 描述为权利要求书/说明书/答复意见的「成品格式」 | P2 | S | fixed（W7） |
| W7-05 | `scripts/patent-authority-metrics.ts:695-707` | 回归防线缺口 | 哈希第三态（W6-S3-03）无测试，只有一次性 CLI 实跑 | P2 | S | fixed（W7） |
| W7-06 | `patent-core/src/workflow/plan-digest.ts:76`；`patent-workflow/src/workflow-store.ts:241,247`；`patent-tools/src/tool/patent-flexible-plan.ts:492` | 覆盖率门禁红 | 专利域分片覆盖率 6 处未覆盖：`parsePlanId` 的拒绝分支、`planId` 载入的两个非法分支、`run` 的 `workRoot` 分支。均为 W4–W6 改动引入，`test:coverage` 会红 | P0 | S | fixed（W7） |
| W7-07 | `patent-filing/src/filing/case-dir.ts:36-41`；`patent-tools/src/tool/build-pdir-figure-artifact.ts:172-177` | 重复基线漂移（门禁红） | 两处案卷解析 6 行同构（W3/W5 P0 修复引入）；`duplication-gate.spec.ts` 在 `maskMarkers:false` 模式报 added，`pnpm run test` 会红。两处失败语义不同（一处抛 filing 错误、一处抛带 tool 字段的工具错误），不做跨包抽取 | P0 | S | fixed（W7） |

修复与验证：
- W7-01：`defaultPlanStore` 接收 `deps.workRoot`；`JsonFileStore.save` 先 `fileFor(id)` 再 `mkdir`。新增「逃逸案号不在案卷根外建目录」与「非法 id 不创建目录」两例。
- W7-03：`gateText` 改为 `Reflect.get` 的 total 读取；两处 matcher 改为显式键比较与 `issues.some(...)`。`pnpm run lint` 复跑通过；`patent-rule` 入口行号位移使 `docs/config-catalog.md` 过期，已用 `pnpm run gen-config-catalog` 重生成并随本批提交。
- W7-04：§2.2 改为「素材读取与人工改稿的 tracked-changes 修订；正式交付件由 `render_patent_document` / `build_patent_filing` 生成」。
- W7-05：抽出 `summarizeHashes()` 并新增 4 例（无校验 / 全一致 / 含不可用 / 不一致或缺失），spec 23 → 27 例。
- W7-06：新增 `plan-digest.spec.ts`（成功回读 + 5 个拒绝形状）、`workflow-store.spec.ts` 增加 3 个 `planId` 负例、`patent-flexible-plan.spec.ts` 增加「配置工作根后 run」用例并断言落盘目录。
- W7-07：按 `pnpm run duplication:baseline` 的既有流程复核后接受该对（138 对 / 12 跨域），`duplication-gate.spec.ts` 与 `pnpm run duplication` 复跑通过；抽取共享解析器列入 Wave 4（W2-12 同族）。

## W7 Wave 重排

99 条 open P1 去掉 18 条跨周重复后为 81 个工作项，另加 W7 复核新登记的 1 条（W7-02）共 82 个。Wave 1 = 26 / Wave 2 = 34 / Wave 3 = 22。
分档判据：

- **Wave 1**：安全边界、法律结论/依据错误、门禁 fail-open 或恒真、数据丢失或静默错误、证据账本自相矛盾、跨域门禁红。
- **Wave 2**：交付件正确性（附图/PDF/文书结构）、契约与状态机（取消、检查点、缓存并发）、规则资产语义、测量完整性。
- **Wave 3**：测试质量（覆盖错觉/恒真断言/固化缺陷）与快照覆盖缺口；与对应源码项同 PR 的测试项已并入该源码项。
- **Wave 4**：P2 集群（480 条，按包与主题聚合后单独立项）。**Backlog**：P3（644 条）已由 #1232 三批清理（PR #1263、#1264、#1265）逐条回源，明细与状态见 `reports/patent-quality-p3-register.md`；P3 不再作为长期跟踪项。

### 波次状态（2026-12-18）

| 波次 | 范围 | 已落地 | 遗留 |
|---|---|---|---|
| Wave 1 | 26 项 | 26 项（#1107、#1109；W1-25 于 2026-12-12 复核闭合） | — |
| Wave 2 | 34 项 | 34 项（#1110；W2-33 由事件类型提交补齐；W2-34 接受原样嵌入；XP-008/012/013 已修；XP-011 于 2026-12-14 落地） | — |
| Wave 3 | 22 项 | 22 项（#1113；W3-22 由 `patent-oa-approval` 快照补齐；W3-21 前提消失，2026-12-14 销号） | — |
| Wave 4 | P2 480 条 | 具名批次至第二十三批（#1127–#1143）；P2 明细按 `reports/patent-quality-p2-register.md` 排期为第 24–31 批，W4-1a–W4-8e 已闭合主体（#1192–#1211 等）；§8 记 445 已修 / 35 open（W4-8e 收口 443 / 37，S9-10、S10-004 随后闭合） | 第 24–31 批主体已合并；`G-W2R2-*` 余 24 条见 #1230（PR #1241，在审），闭合后 §8 为 469 / 11（deferred 4 + wontfix 3 + 登记 4） |
| Backlog | P3 644 条 | 644 条已回源闭合（#1263、#1264、#1265） | deferred 0；accepted 583 条保留理由见 `reports/patent-quality-p3-register.md` |

### Wave 1 —— 安全 / 法律结论 / 门禁 fail-open / 数据丢失 / 审计

| 项 | 吸收的台账 ID | 面 | 工作量 | 主题 |
|---|---|---|---|---|
| W1-01 | W2-S3-008 | patent-core | S | 摘要附图号与 patentType 因 camelCase/snake_case 不一致而丢失 |
| W1-02 | W3R1-S4-003 | patent-data | S | PatSnap data 缺失时整批报「未返回该号」 |
| W1-03 | W3R1-S4-004 | patent-data | S | CNIPR 页面文本缺失时产出零记录成功条目 |
| W1-04 | W4R1-S1-02 | patent-tools | S | ClaimRefIssue 缺 reference-range，区间引用缺陷被丢弃 |
| W1-05 | W4R1-S2-02 | patent-tools | S | 4 条规则无 legalBasis，门禁静默放行 |
| W1-06 | W4R1-S2-04 | patent-tools | S | CON-COMP-0104 语义反转且恒真，正常路径永不生效 |
| W1-07 | W4R1-S2-06 | patent-tools | S | 46 组同义词与 synonym_match 规则零相交，资产无效 |
| W1-08 | W4R1-S3-01 | patent-tools | M | legal_gaps_passed 对 block 级未评估 fail-open |
| W1-09 | W4R1-S3-10 | patent-tools | S | 证据审查误引指南 4.3.2（应为 4.3.1）；claim-lint 漏引细则第二十五条 |
| W1-10 | W4R2-S2-02 | patent-tools | S | 写盘侧与复核侧判据不同源（textClearanceMm） |
| W1-11 | W4R2-S3-02 | patent-tools | M | needs-review 只写 warn，聚合门禁判为通过 |
| W1-12 | W5-S2-03 | patent-tools | S | 隐式锚点被遮挡仍判 passed |
| W1-13 | W5-S6-01 | patent-tools | S | 「制备/制造/合成+治疗方法」被误判为疾病治疗方法 |
| W1-14 | W5-S6-04 / W5-U6-01 | patent-tools | M | A26.4 覆盖永不触发（特征只抽「所述X」） |
| W1-15 | W5-S7-03 | patent-tools | M | A33 报告者不进判定通道，缺段即「不适用→通过」 |
| W1-16 | W6-S4-05 | patent-workflow | S | 续跑用新 input 配旧上游产出，账本与摘要矛盾且不报错 |
| W1-17 | W2-S1-002 | patent-core | M | prior_art 回退清理后永久丢失 |
| W1-18 | W2-S2-001 / W5-S4-02 / W6-S4-02 | patent-core + patent-tools + patent-workflow | M | 检查点/恢复不校验 graphId 且按 graph-step 命名，跨图恢复可注入状态 |
| W1-19 | W5-S4-04 / W6-S12-04 / W6-S4-06 | patent-tools + snapshots + patent-workflow | S/M | recap 把审批门当普通阶段；出厂配置下恢复协议是死代码。2026-12-09 裁决见 `reports/patent-quality-w1-decisions.md`：拒绝含门 recap + 新增无放行续跑；2026-12-09 已实现 |
| W1-20 | W6-S5-01 | patent-workflow | M | 配了 figureApprovalIssuer 而无密钥时 receipt 不验签 |
| W1-21 | W6-S7-01 / W6-S8-01 | patent-teams | M | 成员持 write/bash 可改 team.json 绕过能力与质量门禁。2026-12-09 裁决并实现：状态目录默认移出 workspace |
| W1-22 | CAL-S4-002 | patent-fees | S | 无金额时仍报 applied: true、「已按减缴计算」 |
| W1-23 | CAL-S5-001 | tool-literature | S | 运行时 import 的 dsh-util-values 只在 devDependencies |
| W1-24 | CAL-S5-003 | tool-literature | M | 模型提供 URL 不限 scheme/host，不阻断私网 |
| W1-25 | W6-S11-01 | docs | S | 两条持久化记录声明同一 previous，verify-persistence-changes 红 |
| W1-26 | CAL-S4-006 | patent-fees | M | 类型过滤排除的费用被当成确定零，complete: true 给出误导合计 |

### Wave 2 —— 交付件正确性 / 契约与状态机 / 规则语义 / 测量

| 项 | 吸收的台账 ID | 面 | 工作量 | 主题 |
|---|---|---|---|---|
| W2-01 | W5-S4-03 / W6-S4-03 / W6-S5-02 / W5-U5-02 | patent-tools + patent-workflow | M | 取消以抛错结束，丢运行记录与恢复点 |
| W2-02 | W5-S1-02 | patent-tools | S | PDIR reader 宽、payload schema 严，投影拒绝自己的输出 |
| W2-03 | W5-S1-03 | patent-tools | S | 第三角请求只记 advisory，PDIR 按第一角输出（镜向错误） |
| W2-04 | W5-S2-02 | patent-tools | M | terminalFindings 在 PDIR 映射时整体丢弃 |
| W2-05 | W5-S2-04 | patent-tools | M | positionHintMm 指代不一致，带引线标注整组偏移 |
| W2-06 | W5-S2-05 | patent-tools | S | 一次补丁改两个视图追加同 id 标注 |
| W2-07 | W5-S2-06 / W5-U2-03 | patent-tools | S | 贝塞尔补尾输出 4 参数 C，该边从量测中消失 |
| W2-08 | W5-S2-07 / W5-U2-02 | patent-tools | L | 非剖视 view_name 标注无图元，带图名图必然验收失败 |
| W2-09 | W5-S3-01 | patent-tools | S | spacingMm 无下界，可产生 1e8 次循环 |
| W2-10 | W5-S5-02 / W5-U4-02 | patent-tools | S | 面板合并标号表不去重，共享组件重复列举 |
| W2-11 | W5-S5-03 / W5-U4-03 | patent-tools | S | 复用键漏 rotate_deg/figure_count，FIG.1 缺图号 |
| W2-12 | W4R1-S4-01 / W4R2-S4-02 / W4R2-S4-03 | patent-tools | M | 标号唯一性：显式/preferred 不查 reserved，跨 componentId 不查重 |
| W2-13 | W4R1-S4-03 / W4R2-S4-04 | patent-tools | S | 「根据权利要求1所述的装置10」被读成层级声明，误报正确写法 |
| W2-14 | W4R1-S4-02 | patent-tools | S | 附图说明硬编码「本发明实施例提供的」，与实用新型术语矛盾 |
| W2-15 | W4R2-S1-02 | patent-tools | M | PDF body 读取无期限 |
| W2-16 | W4R2-S1-04 | patent-tools | S | 固定等 20 ms 断言服务已激活（flaky 待核） |
| W2-17 | W5-S6-02 | patent-tools | S | 并列图号「图1、图2」导致名称缺失与连锁报错 |
| W2-18 | W5-S6-03 | patent-tools | M | 端点检查覆盖背景技术引用且固定标注「具体实施方式」 |
| W2-19 | W5-S6-05 / W5-S6-07 / W5-U6-02 | patent-tools | S | 草稿/校验往返失败：Markdown 标题与裸标号 |
| W2-20 | W5-S6-06 | patent-tools | M | 悬空标号只看识图结果，不读权威标号表 |
| W2-21 | W5-S7-01 / W5-U7-02 | patent-tools | S | 空白/— 产物路径通过校验，条目解析器看不见 |
| W2-22 | W5-S7-02 | patent-tools | S | 取消未映射 tool_aborted；legal-status 写成逐篇 UNKNOWN |
| W2-23 | W3R1-S3-001 | patent-document | M | 固定页表单不折叠空续页，交付件恒多一页空白 |
| W2-24 | W3R1-S3-002 | patent-document | S | 表单自带空白页码与渲染器盖章的 N/M 并存 |
| W2-25 | W3R1-S4-005 | patent-data | M | in-flight 合并共享第一个调用方的取消与期限 |
| W2-26 | W3R1-S4-006 | patent-filing | S | 引擎失败消息内联最多 4 MB stdout/stderr |
| W2-27 | W4R1-S2-03 | patent-tools | M | 163 条规则无有效期字段，无法判定是否现行 |
| W2-28 | W4R1-S2-05 | patent-tools | S | rule_check 丢弃全部加载警告 |
| W2-29 | W4R1-S2-07 | patent-tools | M | domains/legal 5 条无 scope 永不可达；电气/化学规则量失衡 |
| W2-30 | W4R1-S2-08 | patent-tools | M | 60 条单元素 structural 规则误报 critical |
| W2-31 | W6-S1-01 | scripts | S | 回归比较不校验 runsPerCase，噪声容限静默退化 |
| W2-32 | W6-S1-02 | scripts | XS | 复用 --work-dir 时 round 1 不清空，读上次证据仍成功 |
| W2-33 | W6-S11-04 | patent-teams | S/M | 落盘事件 status 是裸 string，增删状态不改 digest |
| W2-34 | W7-02 | patent-tools | M | 外观设计 PDIR 的 raw 图元只映射外框；已裁决接受原样嵌入，片段进入成品 SVG |

### Wave 3 —— 覆盖与测试质量

| 项 | 吸收的台账 ID | 面 | 工作量 | 主题 |
|---|---|---|---|---|
| W3-01 | W2R2-S1-012 | patent-core | M | 合并/保留用例只断言 toBeDefined |
| W3-02 | W2R2-S3-001 | patent-core | S | adversary handler 全流程只断言类型 |
| W3-03 | W2R2-S3-002 | patent-core | S | 恒真断言：检查的字符串在 src 中不存在 |
| W3-04 | W2R2-S4-001 | patent-core | S | 全图用例只断言最终报告，未验证各节点执行 |
| W3-05 | W2R2-S5-001 | patent-core | S | toContain('') 恒真 |
| W3-06 | W2R2-S5-002 | patent-core | S | 缺 feature 的低分项被过滤，反馈误报「全部充分」 |
| W3-07 | W2R2-S5-004 | patent-core | M | 空关键词死循环、缺 requiredElements 静默通过未守护 |
| W3-08 | W3R2-S1-01 | patent-document | S | 畸形法律标题被写成精确期望 |
| W3-09 | W3R2-S2-01 | patent-rule | M | 本包唯一真组合测试不在任何活跃 CI 车道 |
| W3-10 | W3R2-S4-01 | patent-knowledge | S | LIKE/prefix 排除法条行的断言指向从未插入的 d5 |
| W3-11 | W5-U1-01 | patent-tools | S | 负向表第三列期望文本被当 expect 提示，29 行只断言错误类 |
| W3-12 | W5-U1-02 | patent-tools | S | 证据回退被断言成 missing=[] |
| W3-13 | W5-U2-01 | patent-tools | M | 剖视端子失败在 solver/PDIR 层零断言 |
| W3-14 | W5-U2-04 | patent-tools | M | move 夹具手搓 component-target，核心路径不可达 |
| W3-15 | W5-U3-01 | patent-tools | M | not_assessed 返回 checkedSvgSha256、strict 不阻断被钉成期望 |
| W3-16 | W5-U3-02 | patent-tools | S | 重复落版只断 metadata 一枚 |
| W3-17 | W5-U3-03 | patent-tools | S | paperGapMinMm 无生产调用方，却被测成已生效 |
| W3-18 | W5-U4-04 | patent-tools | S | 全链成功/回退的 checkedSvgs 语义无断言 |
| W3-19 | W5-U5-01 | patent-tools | S | 跨图恢复零用例 |
| W3-20 | W5-U7-01 | patent-tools | S | patents: [] 参数校验冒充 PDF 通道已接线 |
| W3-21 | W6-S12-02 | snapshots | M | 「暂停记录不被 recap 覆盖」在语料里零落点；前提消失（W1-19 裁决 recap 拒绝含审批门的 manifest，暂停记录与 recap 不再共存），2026-12-14 销号 |
| W3-22 | W6-S12-03 | snapshots | M | 审批门只钉「开关关闭」一侧，出厂配置零覆盖 |

### 跨包线索（XP）的 Wave 归属

| 线索 | 归属 |
|---|---|
| XP-010、XP-015 | 已修（W3 输出门禁、W6 文书语料门禁） |
| XP-009 | 并入 W1-03 |
| XP-008、XP-011、XP-012、XP-013 | Wave 2 |
| XP-001、XP-002、XP-003、XP-004、XP-014 | 已修（Wave 4 收敛，见下节「Wave 4 进度」与「跨包线索」） |
| XP-005 | 维持现状（既有裁定） |
| XP-006、XP-007 | 已闭合（2026-12-14 复核；见跨包线索表的关闭记录） |

### Wave 4 进度

Wave 4 的具名 P2 条目按包与主题逐批收敛；第 24–31 批为 `reports/patent-quality-p2-register.md` 的 P2 明细批次，按 W4-* 拆分，每批一个或数个 PR：

| 批次 | 条目 | PR | 状态 |
|---|---|---|---|
| 第九至十三批 | `EX-SEL` 禁令语义、figure 输出文本、案号树同源、`legalBasis` 引用、超长发明名称（S3-14） | #1127–#1131 | 已合并 |
| 第十四至二十一批 | 门禁用中文子串推断（S2-10）、渲染器封闭清单（S2-09）、base/patent 重复规则（XP-014）、同形类型（XP-001、XP-004）、超期月数（XP-003）、引用豁免审批（S2-13）、报告型门禁入聚合（S2-12） | #1132–#1139 | 已合并 |
| 第二十二批 | 网络取回原语归属（XP-002）、v1 复核净距（S5-05） | #1141–#1142 | 已合并 |
| 第二十三批 | PDIR 证据账本 | #1143 | 已合并 |
| 第二十四批 | 附图交付件正确性（G-W5R1-S1/S2/S3/S5、G-W5R2-U1/U2/U3） | W4-1a #1194、W4-1b #1192、W4-1c #1196、W4-1d #1197 | 已合并 |
| 第二十五批 | patent-core 契约（W2-S1-*、W2-S2-*、W2-S3-*、G-W2R2-*） | W4-4 #1193、#1234、W4-4b #1241 | 已合并；W4-4b 在审 |
| 第二十六批 | 脚本门禁与评测（W6 S1–S3、W7-05） | W4-2 #1198 | 已合并 |
| 第二十七批 | 工作流与团队（W6 S4–S8、G-W6-GAP-S8） | W4-3a #1201、W4-3b #1202 | 已合并 |
| 第二十八批 | 文书与规则资产（W3 PR/DL/LAW/S3、G-W3R2 T1/T2/T4/T5） | W4-5a #1204、W4-5b #1205 | 已合并 |
| 第二十九批 | 数据与知识（W3 S4/KN、G-W3R2 T3/T6/T7） | W4-6a #1207、W4-6b #1208 | 已合并 |
| 第三十批 | 技能、文档、快照、持久化（W6 S9–S12、G-W6-GAP-S11、W7-04） | W4-7 #1209、S9-10 #1235、S10-004 #1236 | 已合并（S12-05/07/08/11 仍登记） |
| 第三十一批 | W1 小包与 patent-tools 非附图尾量 | W4-8a #1209、W4-8b/W4-8c #1210、W4-8d/W4-8e #1211 | 已合并 |

具名 P2 的当前处置：

- S3-13 已裁决并落地（2026-12-10）：按电子送达口径，`patent_workflow_run` 入参改名 `rejectionDecisionDeliveryDate`、状态键改名 `rejection_decision_delivery_date`；纸件邮寄的 15 日推定不代算，由调用方先折算成送达日。见 `docs/upgrade-guide/v0.2.3-alpha.4/patent-admissibility-delivery-date/`。
- S5-03 已裁决并实现（2026-12-10）：按规模拒绝，`synchronousDotLimit` 对强制导向引擎限 20,000 字符、分层引擎限 64,000 字符，超限报错并说明上限；已随 #1143 合并。

未具名 P2 剩余量：P2 总量 480 条已由 `reports/patent-quality-p2-register.md` 分解为 214 条具名 + 266 条主题组（W6 的 `G-W6-GAP-S8`、`G-W6-GAP-S11` 与 `G-W6-S2-MIX` 5 条差额已于 2026-12-12 回填具名），并按第 24–31 批排期。W4-1a–W4-8e（#1192–#1211 等）已执行第 24–31 批主体：W4-8e 收口时 §8 记 443 已修 / 37 open，S9-10 与 S10-004 随后闭合至 445 / 35；`G-W2R2-*` 余 24 条由 #1230 处理（PR #1241，在审），闭合后 §8 为 469 / 11，剩余 11 条 = deferred 4（CAL-S2-010、W2-S1-012、W2-S3-010、W2-S5-009）+ wontfix 3（CAL-S4-007、W2-S1-007、W2-S4-001）+ 登记 4（S12-05/07/08/11）。

早前核查中确认已闭合、不再单列的具名 P2：S1-04（atom 注册包装为 effect）、S1-05 与 S1-27（分析 schema 与自家输出对齐）、S1-07 与 S4-06（空白路径与索引嵌套，见 #1122）、S3-04（MANIFEST 校验 sha1）、S3-06（record 的截图告警）、S3-08（账本源缺失影响 passed）、S3-11（载体删除降级）、S4-04（复用键含图号总数与旋转角）、S4-05（体例图型 id 校验，见 #1117）、S4-07（视口属性正则）、S5-02（标号按最长命中）、S5-04（FreeCAD 临时名随机化）。

## 跨包线索

| ID | 涉及包 | 线索 | 状态 |
|---|---|---|---|
| XP-001 | patent-index-asset ↔ legal-law | `IndexedArticle` 与 `LegalArticleEntry` 同形重复，权威类型未被复用 | fixed（#1135） |
| XP-002 | tool-literature ↔ patent-tools ↔ patent-core | `networkFetch` 归属错误；PDF 取回/三检存在多份权威 | fixed（#1141） |
| XP-003 | patent-fees ↔ patent-deadline | "已超期月数"口径两边各算，只有部分断言 | fixed（#1137） |
| XP-004 | methodology ↔ patent-core | `TrizSeparationView` 两个权威；signals 可变性预期不一致 | fixed（#1136） |
| XP-005 | writing-patterns ↔ patent-deadline | `asset-location.ts` 逐字同构（既有审阅已决定维持现状） | 已知 |
| XP-006 | 全域 | 覆盖率门禁当前为红（域外 5 个失败文件），专利覆盖率需分片判定 | closed（2026-12-14：PR #1185、#1186 的 coverage 车道通过；旧的 5 个失败是负载型 5s 超时，单独运行通过） |
| XP-007 | 全域 | 5 个 doc-sync 门既有失败（非专利域） | closed（2026-12-12 复核 doc-sync 54/54 通过；2026-12-14 PR #1185、#1186 的 docs 车道通过） |
| XP-008 | patent-document ↔ patent-workflow | OA 答复篇幅配额双写（`draftSchema/generic.ts:131-137` ↔ `OA_RESPONSE_DRAFT_BUDGET`），注释自认需手工同步 | fixed（预算移入 `patent-core`，槽位配额改为推导） |
| XP-009 | patent-data ↔ patent-tools | CNIPR 法律状态已产出 `item.error`，消费方 `patent-legal-status.ts:208` 只判 `records.length === 0` 就跳过 | fixed（W1-03） |
| XP-010 | patent-rule ↔ patent-document | 输出门禁原以工具结果文本为判据，渲染工具结果无正文；已在 W3 P0 修复中改为同时判 `draft` 参数 | fixed |
| XP-011 | patent-workflow ↔ patent-filing | `artifacts.putContentAddressed(caseDir, …)` 信任调用方给的 `caseDir`；S4-001 只堵了生产方入口，存储层仍无根内校验 | fixed（2026-12-14）：`createArtifactStore(rootDir)` 返回限制在根内的四项读写操作，越界（含目录自身 symlink 指向根外）以 `case-outside-root` 拒绝；`createUnconfinedArtifactStore()` 是显式的关闭入口。写侧 `verify_patent_figure`、`record_figure_review`、`build_pdir_figure_artifact`、工作流制品采集与补采已走实例；读侧 `response_diff`、`patent_workflow_run` 的制品注入已走实例。`figure/capabilities.ts`（插件加载期无会话 cwd）与 `figure/verification.ts`、`figure/pdir-checks.ts`（纯函数库）保持自由函数，单段案号约束由 `patent-filing` 与工具层的 `resolveCaseDir` 保证。升级指南：`docs/upgrade-guide/v0.3.0-rc.1/patent-artifact-store-root/` |
| XP-012 | patent-tools ↔ patent-knowledge | `law-search.ts` 把任何 `search()` 异常包装成 `setup_required`，抹掉 `KnowledgeDbVersionError` 的版本语义 | fixed（保留版本错误类型） |
| XP-013 | patent-tools ↔ patent-knowledge | `patent-case-search` 的空结果没有「不得据此下结论」免责语（`law-search` 有）；与 KN-03 组合成假阴性链路 | fixed（空结果补免责语） |
| XP-014 | patent-rule 资产 | `assets/rules/base/compliance.yaml` 与 `patent/compliance.yaml` 三条规则逐字相同，`BASE-CITE-001` 与 `PAT-CITE-001` 是同一核验两套 id；无机器校验 | fixed（#1134） |
| XP-015 | scripts ↔ patent-document | `verify-patent-document-output.ts` 的 `collectTemplateExamples` 在模板缺 `example.html` 时静默跳过，门禁可空跑 | fixed（`templateCorpusProblems` 缺样例即失败） |
| XP-016 | patent-core ↔ 全部路径工具 | `resolveConfinedPath` 的注释声称拦截根内指向根外的 symlink，但 `resolveRealPath` 只对已存在的**祖先目录**做 realpath，末端目录本身是 symlink 时回归一不到真实位置，校验放行 | fixed（2026-12-14）：`resolveRealPath` 对已存在的路径整体 realpath，末端 symlink 归一到目标；`real-path.spec.ts` 与 `paths.spec.ts` 各补一条末端 symlink 用例，`createArtifactStore` 的 symlink 用例同源验证 |

## P0 修复记录

| ID | 修复提交 | 回归测试 | 验证命令与结果 |
|---|---|---|---|
| W2-S1-001 | 结构化条目提交 | `atoms-notice` 钉住生产者输出；`adversary-model`/`adversary-branches` 改读结构化键 | `vitest run adversary-model adversary-branches atoms-notice` → 84 通过 |
| W2-S5-001 | 导出校验提交 | `verify-patent-core-exports.spec.ts` 新增「star 不能为未标记导出背书」 | spec 7 通过；`pnpm run verify-patent-core-exports` 通过 |
| W2-S5-002 | 数值范围提交（单一字母单位保持大小写敏感） | `numeric-range.spec.ts` 新增 5G/3D/3M 与 5G vs 5-10g 回归 | `vitest run novelty/numeric-range*` → 51 通过 |
| W3R1-S2-DL-01 / W3R1-S4-001 / W3R1-S4-002 / W3R1-S1-PR-01 | 关闭三个静默放行的 W3 门禁（含期限届满日不顺延、案号越界、交付门禁与渲染正文判定） | `case-dir.spec`、交付核验用例、`deadline` 单测、`patent-rule` 输出门禁用例 | `vitest run packages/patent` 通过；`verify-patent-rule-alignment` 通过 |
| W4-S1-001 | 关闭四个 W4 P0 门禁（同一提交） | `patent-workflow.spec.ts` 工作根拒绝 `../`/`a/b`/绝对路径/`..\`；`response-diff-tool.spec.ts` 工具级拒绝 | `vitest run patent-tools` → 3,724 通过；`pnpm run typecheck` 5 gates 通过 |
| W4-S2-001 | 同上 | `merged-rule-assets.spec.ts`：旧文号命中、错引 2009/20 命中、现行依据不命中 | `vitest run patent-rule` → 569 通过；`verify-patent-rule-citations` 通过 |
| W4-S3-001 | 同上 | `response-check-atom.spec.ts` 断言 `unevaluated === ['PR-OA-008','PR-OA-009']` | `vitest run response-check-atom legal-gaps` → 78 通过 |
| W4-S2-002 | 同上 | `figure-verification.spec.ts` 新增「记录与重算一致但 renderCheck failed → `check-failed`」 | `vitest run patent-tools patent-filing patent-core` → 6,127 通过 |
| W5-S1-001 | 关闭四个 W5 P0 门禁（同一提交） | `figure-pdir-artifact-tool.spec.ts`：blocking 标号冲突 → prepare.ready=false、build 抛阻断级；appearance prepare 被拒绝 | `vitest run patent-tools` → 3,730 通过 |
| W5-S4-001 | 同上 | `patent-workflow.spec.ts` 与 `patent-workflow-run.spec.ts` 各新增工作根拒绝用例 | 同上 |
| W5-S5-001 | 同上 | `figure-generate-tool.spec.ts` 断言 panels 每张图都有 `checkedSvgs`；`dot-panels` baseline 重录 | 同上 |
| W5-S5-002 | 同上 | `figure-generate-tool.spec.ts` 新增「panels + failOnRenderFindings + 缺陷 SVG → 工具失败」 | `vitest run figure-generate-tool` → 通过 |
| W5-S4-002 | 同上 | `patent-workflow-run.spec.ts` 新增「合法案号落在 `<workRoot>/<caseId>/workflow-runs`」正向对照 | `vitest run patent-workflow-run` → 通过 |
| W6 共 12 条 | 见 W6 段「修复」列与各自提交主题 | 见 W6 段 | W7 全量复跑：`packages/patent` 526 文件 / 9,433 用例、11 个专利快照、10 条专利门禁 |
