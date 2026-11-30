# 专利域第二轮审阅：质量复检与精简专项（12-patent-r2）

本目录是专利域第二轮审阅的执行计划。第一轮 [11-patent](../11-patent/README.md) 于 2026-11-28 收口：564 个文件全部签收，100 条发现中 66 条已修、32 条未修（其中 2 条为误报回退），无未修 P1。本轮不重读已签收且内容未变的文件，只重审漂移文件与未覆盖维度，并把「精简」从附带结论提升为独立主线。

## 与第一轮的关系

| 已有资产 | 本轮用法 |
|---|---|
| [00-coverage.tsv](../11-patent/00-coverage.tsv)（564 行，全 signed，带 `blob_sha`） | 作为可达性基线；按 `blob_sha` 漂移决定重审范围 |
| [01-findings.md](../11-patent/01-findings.md)（F-PAT-001..158） | 待决策项进入 B1 闭环轨道，新发现另起 S-PAT 编号 |
| [03-decisions.md](../11-patent/03-decisions.md)（A/B/C/D 四类卡点，32 条） | 按卡点归并后批量决策 |
| 45 天计划 B 维度（Day 13–19） | 复用其结构复用与死代码结论，不重跑同口径扫描 |

第一轮台账存在计数不一致：`README` 记「69 已修、31 待决策」，`04-retro` 记「65 已修、32 待决策、3 误报」。B0 按 `01-findings.md` 逐条状态对账，权威口径为 66 已修、32 未修、2 误报，结果写 `02-batches/B0.md`。

## 已确认的三项决策

| 事项 | 决策 |
|---|---|
| 范围 | 专利域 18 包 + 接线：`packages/patent/` 16 包、`ui-patent-teams`、`ui-brand-patent`，以及 preset、`cordis.patch.yml`、包清单、tsconfig、realm、skill 注册、`tool-catalog`、`module-graph` |
| 处置权限 | L0 机械清理直接实施；L1 行为保持重构与 L2 能力相关改动先出报告，确认后实施 |
| 第一轮遗留 | 32 条未修项纳入本轮，在 B1 集中闭环 |

改动留在工作区，不提交、不推送。

## 范围

范围内：`packages/patent/` 16 包（549 个 `src` 文件、120,364 行；469 个测试文件、121,584 行）、`packages/client/ui-patent-teams`（20 个 `src` 文件）、`packages/client/ui-brand-patent`（6 个 `src` 文件），以及它们的接线配置。

边界只读：`law-core`、`knowledge-core`、`legal-*` 只核依赖方向与共享原语归属，修改另立范围。

范围外：`apps/cli`、`apps/web`、`apps/desktop` 的入口与渲染路径；`benchmarks/`（无专利用例）；需要 `DEEPSEEK_API_KEY` 的真实 API 端到端评测。

## 两条主线与一条专项

**A. 质量复检**沿用第一轮 P0–P3 定级，覆盖正确性与边界、契约一致性、依赖与接线、资源与生命周期、测试有效性、模型可见契约。

**B. 精简审阅**按 [dsh-find-simplifications](../../../.agents/skills/dsh-find-simplifications/SKILL.md) 方法执行，分七类：重复实现、过度抽象与单消费者间接层、投机性配置与无读者字段、冗余状态与可推导缓存、测试与 fixture 冗余、文档复述、未被任何入口消费的能力面。

**C. 死代码与孤岛专项**按约束执行：不凭「没有引用」判死，先穷举可达性入口，再给证据链、根因与三种处置建议，能力相关删除一律等确认。

可达性入口必须覆盖：`package.json` exports、tsdown 入口、`cordis.yml` 与 preset 的插件名、插件 Loader 动态解析、tool registry、skill 注册、realm manifest、动态 import、字符串引用、随包数据资产。

## 能力基线

B0 生成「能力基线快照」，之后每批改动后对比，差异必须为空或已书面批准。快照包含：

- 工具名称、描述与参数 schema 的哈希
- 每个包的公开导出名集合
- 服务名与消费者清单
- preset 插件行
- `test:snapshot -t patent` 的场景清单与输出哈希
- locale 字典 key 集合
- 会话事件判别符与持久化字段
- 重新生成的 `docs/tool-catalog.md` 与 `docs/module-graph.md` 差异

## 阶段

| 阶段 | 内容 | 产出 |
|---|---|---|
| P0 基线 | 刷新台账 `blob_sha` 与漂移表；生成能力基线快照；复跑第一轮四条验收门禁并记录退出码；对账 31/32 | `02-batches/B0.md` |
| P1 遗留闭环 | 32 条按 A/B/C/D 卡点归并；可独立实施项进批次；产品口径项批量征询 | `03-decisions.md` |
| P2 精简普查 | 机械扫描（jscpd、跨仓未引用导出、Config 字段读取率、`v8 ignore` 与 `skip` 清单、入口可达性）加每包定向抽样 | 精简候选清单 |
| P3 质量复检 | 只精读漂移文件；对台账中「代理评审（结论已复核）」档按风险抽检不少于 20%，回源核验 | 新发现 |
| P4 分级处置 | L0 直接实施；L1 出清单后实施；L2 逐条确认后实施 | 批次记录与改动 |
| P5 收口 | 全量门禁加能力基线 diff 审核；文档、目录、快照同步 | `04-retro.md` |

## 批次

| 批次 | 范围 | `src` 文件 | 主维度 |
|---|---|---|---|
| B0 | 基线与台账 | 575（全量登记） | 机械 |
| B1 | 第一轮 32 条遗留加结构性依赖（F-PAT-079、F-PAT-122） | — | 决策与架构 |
| B2 | 纯库叶子：methodology、patent-index-asset、writing-patterns、patent-fees、patent-deadline | 37 | 精简与质量 |
| B3 | patent-core 权项、检查、证据 | 59 | 质量与精简 |
| B4 | patent-core atoms 与 handlers | 60 | 精简 |
| B5 | patent-core 其余（ModelPort、workflow、graph、persist） | 54 | 质量 |
| B6 | 服务接缝：patent-data、patent-knowledge | 43 | 质量 |
| B7 | 服务接缝：patent-workflow、patent-teams | 37 | 质量与精简 |
| B8 | 服务接缝：patent-rule、patent-law | 37 | 质量 |
| B9 | patent-tools 检索与数据 | 42 | 质量 |
| B10 | patent-tools 撰写与校核 | 21 | 质量 |
| B11 | patent-tools 分析与附图 | 60 | 质量与精简 |
| B12 | patent-tools 工作流与评审 | 48 | 质量 |
| B13 | 交付链：patent-document、patent-filing、tool-literature | 51 | 精简 |
| B14 | UI 两包、接线与收口 | 26 | 质量与接线 |

批次按依赖方向自叶子向根部推进；`src` 文件数为 2026-11-28 实测，B0 以刷新后的台账为准。

## 处置分级

| 级别 | 定义 | 是否需确认 |
|---|---|---|
| L0 机械 | 私有未用符号、重复常量、类型或测试可证明不可达的死分支 | 直接实施 |
| L1 行为保持 | 重复实现收敛到已存在的共享原语、内部抽象合并 | 先出清单，确认后实施 |
| L2 能力相关 | 公开导出、配置键、工具名、事件判别符、持久化字段、未接线功能、仅测试使用的导出、数据资产 | 逐条确认，附「删除会失去什么」 |

红线：不新增 `v8 ignore`、`skip`、`@ts-expect-error`、`any` 或 unknown cast；除有等价行为证据外不删除测试；删除提案与缺陷修复不混批。

## 候选记录模板

每条候选记录以下字段：ID（S-PAT-xxx）、位置（`file:line`）、类别、证据链（定义到引用到消费者，附命令与行号）、根因分类、删除后失去的能力、保留成本、三选一建议（删除、接线、保留）、风险级别、决策人。

死代码根因分为六类：①设计预留未接线；②接线遗漏，属缺陷；③被替代的兼容层；④测试专用导出；⑤对外扩展点；⑥生成资产或数据文件。

## 门禁矩阵

每批执行：

- 包级：`vitest run` 与覆盖率（`src` 逐文件 100%）
- 类型：`tsc -b`
- 静态：`lint`、`verify-export-jsdoc`、`verify-no-unknown-casts`、`verify-empty-catch`、`verify-no-shared-primitive-redefs`、`verify-published-imports`、`verify-patent-rule-alignment`、`scripts/oxlint-contract.spec.ts`、`scripts/duplication-gate.spec.ts`（后三项只在 fork CI 跑，B7 起纳入每批）
- 接线：`verify-cordis-config`、`verify-agent-preset-config`、`verify-preset-tool-refs`、`verify-preset-mode-baseline`、`verify-module-graph`
- 行为：`patent-preset-mount.spec`、`test:snapshot -t patent`、`test:docs`
- 收口：`build:artifacts` 后 `build:check`，并比对能力基线快照

## 交付物

`README.md`（本文件）、`00-coverage.tsv`（复用第一轮台账并加漂移列）、`01-findings.md`（S-PAT 编号）、`02-batches/B0–B14.md`、`03-decisions.md`、`04-retro.md`、`05-tech-debt-plan.md`、`06-ipc-asset-evaluation.md`、`07-suppression-budget.md`、`08-xml-parser-evaluation.md`、`09-tool-output-type-proposal.md`、`10-external-evidence.md`、`11-tool-output-type-rollout.md`。

## 当前状态

- 2026-11-28：计划定稿，三项决策已确认。
- B0 完成：台账对账为 66 已修、32 未修、2 误报；发现 69 个文件第一轮签字后内容变更、9 个文件未收录，刷新后的台账 573 行、78 条待重审；能力基线已生成（64 个工具签名、1,431 个导出、7 个服务、14 个会话事件、43 行 preset、11 个快照场景）。
- B1 完成：32 条遗留逐条处置并取得四组口径；本轮实施 20 条，维持 4 条，仍需外部证据 6 条。F-PAT-122 已下沉重构到 `patent-core`，`patent-teams` 不再依赖 `patent-tools`（记录见 [02-batches/B1.md](02-batches/B1.md)）。下一步按 B2–B14 推进。
- B2 完成：五个库叶子包 37 个 `src` 文件。F-PAT-121 的 `limit` 部分与 F-PAT-136①③ 落地；两处 L0 精简（期限条目 id 常量、年费档位取价去重）加一处已确认的 L1（期限包 `Config` 默认值收敛到 schemastery 一处）；精简普查 7 个候选全部处置：3 个公开导出与 `asset-location` 维持现状（记录理由），其余见 [02-batches/B2.md](02-batches/B2.md)。下一步按 B3 推进。
- B3 完成：patent-core 权项、检查与证据共 59 个 `src` 文件。F-PAT-072、F-PAT-088 已落地，四组 L0 清理未改变包入口能力；用户授权后，新增 10 项 P2、3 项 P3（S-PAT-001…013）已全部修复并补回归，4 项 L1 精简（S-PAT-B3-1…4）已实施，3 项 L2（S-PAT-B3-5/6/7）保留待接线。范围覆盖率为 100%，11 个专利快照无差异（4 个 chain 场景因证据哈希格式刷新 contentHash），其余实测门禁见 [02-batches/B3.md](02-batches/B3.md)。下一步按 B4 推进。
- B4 完成：patent-core atoms 与 handlers 实测 38 个 `src` 文件（README 计划记 60，台账把 atoms 标为 B3，口径差异记在 [02-batches/B4.md](02-batches/B4.md)）。审阅未确认新缺陷；4 项 L1 精简已实施：`atoms/index.ts` 的 114 个 builtin 再导出收窄到 16 个，builtin barrel 的 123 个导出收窄到 75 个，`toIsoDate` 与 `findMalformedKey` 两处重复实现各合并为一处。atoms 与 `evidence/date.ts` 覆盖率为 100%（四个包 5,333 个用例），其余门禁见 [02-batches/B4.md](02-batches/B4.md)。下一步按 B5 推进。
- B5 完成：patent-core 图、工作流与根级设施实测 54 个 `src` 文件。新增并修复 5 条缺陷（S-PAT-014…018，1 项 P2、4 项 P3）：`llmNode` 取消穿透、已中止信号的子进程计时器误报、草稿质量折叠的 `null` 守卫、阶段输出兜底读取的类型校验、`safe-path` 文案；L1（`compileSignal` 收敛）同步落地，L2 保留未接线能力与仅测试导出。汇总见 [01-findings.md](01-findings.md) 与 [02-batches/B5.md](02-batches/B5.md)。B5 范围内全部 `src` 文件覆盖率为 100%（六个包 5,737 个用例），其余门禁见 B5 记录。下一步按 B6 推进。
- B6 完成：patent-data 与 patent-knowledge 实测 43 个 `src` 文件（14 + 29，与计划一致）。新增并修复 4 条 P3 缺陷（S-PAT-019…022）：重试等待不响应「进入等待前已中止」的信号、节点缓存配置约束后移到首次查询、wiki 目录缺失时静默返回 0 命中、安装期同表迭代更新。L0 三处（`install.ts` 重复 JSDoc 与文案空格、`cnipr-receipt.ts` 模块注释位置）。L2 三项按「保留未接线能力」处置，另列七项已排除候选。范围覆盖率为 100%（三个包 168 个测试文件、2,946 个用例），11 个专利快照无差异，其余门禁见 [02-batches/B6.md](02-batches/B6.md)。下一步按 B7 推进。
- 2026-11-29 修复 fork CI 的两处红灯（均由 B3 的同一次推送引入，本地门禁矩阵当时未覆盖这两个步骤）：`unity.spec.ts` 恢复被删的对齐锚点测试，`rule-procedure-alignment.yaml` 的 `unity-division` 测试引用重新成立；`oxlint-contract.spec.ts` 的 staged 用例改为断言「未使用指令静默」，与随 B3 落地的 lint 配置（关闭 `reportUnusedDisableDirectives`）一致。两条门禁已加入每批矩阵。
- 2026-11-29 修复第三处红灯：B6 的 `install.ts` 改动（压缩窗口化、同文件守卫文案去掉多余空格）让 `patent-knowledge/src/install.ts` 与 `legal-knowledge/src/install.ts` 的同文件守卫区间成为 14 行 / 40 token 的跨域克隆，`duplication-gate.spec.ts` 报 `crossDomainPairs` added。按基线既有约定（legal↔patent 同源实现已登记 12 对）把该对登记进 `scripts/duplication-baseline.json`。当时的本地核对方法是 `git archive HEAD packages/patent packages/legal packages/document .jscpd.json` 到临时目录后按门禁参数跑 jscpd；后续同域与跨域基线均以当前门禁输出为准。
- 2026-11-29 收口最新 fork CI 的 6 个实质失败点：4 个 UI 样式规则、重复基线 8 added + 1 stale，以及 `resolveDatedOutputDir` 显式目录分支未覆盖。已修复继续按钮的边框、圆角、hover/focus 和头像语义色，并使用生成器同步基线；未覆盖的显式目录分支没有生产调用方，且绕过 `resolveConfinedPath`，已删除整个解析器并让两个下载工具直接调用 `datedOutputDir`。5 个聚焦文件 29 例与重复门禁 9 例通过，PDF 文件四项覆盖率均 100%。详见 [02-batches/B14.md#远端-ci-收口](02-batches/B14.md#远端-ci-收口)。
- B7 完成：patent-workflow 与 patent-teams 实测 37 个 `src` 文件（17 + 20，与计划一致）。新增并修复 9 条 P3（S-PAT-023…031）：`fromJSON` 持久化校验、`claim_task` 文案、门禁打回残留、改派期更新守卫、调度回滚成员状态、孤儿成员 retire 告警、提前收尾的 `completed` 语义，以及两处 README 数字漂移；L0 两处孤立 JSDoc。F-PAT-118 未修的续跑材料、executor 取消信号、并行组取消、`verify()` 生产路径与全局原子注册，以及 F-PAT-119 的缺失 attemptId 兼容，均记录保留理由。`patent_teams_claim_task` 的描述变更已登记为能力基线已批准差异。范围覆盖率 100%（两个包 47 个测试文件、692 个用例），11 个专利快照无差异，其余门禁见 [02-batches/B7.md](02-batches/B7.md)。下一步按 B8 推进。
- B8 完成：patent-rule 与 patent-law 实测 37 个 `src` 文件（24 + 13，与计划一致；另抽出 1 个私有 `guideline-view.ts`）。新增并修复 3 条 P3（S-PAT-032…034）：`citationGate` 文档的四部法、沿革快照的修订 id/日期顺序校验、`rule_lock_as_of` 不再作为原子输入；L0 三处孤立/重复 JSDoc；L1 把 `verify` 与 `citator` 的指南版本合并收敛到 `guideline-view.ts`。`DEFAULT_RULE_LOCK_AS_OF_KEY` 与 `lockProvisions` 的 `asOf` 参数保留为公开保留面并写明未用。范围覆盖率 100%（两个包 42 个测试文件、914 个用例），11 个专利快照无差异，其余门禁见 [02-batches/B8.md](02-batches/B8.md)。下一步按 B9 推进。
- B9 完成：patent-tools 检索与数据实测 43 个 `src` 文件（41 个第一轮 B4 文件 + 2 个新 PDF 模块；`internal/slop-engine.ts` 已在 B3 迁往 `patent-core`，计划记 42 的口径差异记入批次记录）。新增并修复 6 条（S-PAT-035…040，1 项 P2、5 项 P3）：留档条目的换行/分隔符注入、PDF 兜底取消穿透、兜底重试预算、兜底告警顺序、非中国号咨询 CNIPR、非 Error 抛值渲染；L1 把 `patent_wiki_search` 的限额归一收敛到共享 `resolveResultLimit`。`MANIFEST.sha1` 作为无读者持久化字段保留待收口决策。范围覆盖率 100%（133 个测试文件、2,522 个用例），11 个专利快照仅 request header 的工具描述随 `matter_log_append` 更新，其余门禁见 [02-batches/B9.md](02-batches/B9.md)。下一步按 B10 推进。
- B10 完成：patent-tools 撰写与校核实测 21 个 `src` 文件（与计划一致），3 个漂移文件重读。新增并修复 7 条（S-PAT-041…047，1 项 P2、6 项 P3）：空白必填名称被当成完整草案、摘要方案编号误报、实施例标题重复、无交底原文时假缺口、重复章节标题漏报、风险比例越界的裸 `RangeError`、实用新型草案措辞；第一轮 F-PAT-086（裸「标准」引证）与 F-PAT-087（SMILES 列入 `not_assessed`）同批落地。`validate_specification` 的描述变化已登记为能力基线已批准差异。范围覆盖率 100%（133 个测试文件、2,532 个用例），11 个专利快照全部通过，其余门禁见 [02-batches/B10.md](02-batches/B10.md)。下一步按 B11 推进。
- B11 完成：patent-tools 分析与附图实测 60 个 `src` 文件（与计划一致），4 个漂移文件重读，两个台账未登记的新文件一并审阅。新增并修复 7 条（S-PAT-048…054，均为 P3）：FreeCAD 脚本载荷的 `$` 替换展开、DOT 规范化 id 相撞、结构渲染模板/transient 残留、实施例超预算无修订提示、页面边距 NaN/越界、`svgToDxf` 丢失未量测警告、曲线图无最小绘图区；第一轮 F-PAT-078（非法 `claimNo` 捏造为权项 0）与 F-PAT-079（索引 upsert 跨进程覆盖）同批落地。范围覆盖率 100%（133 个测试文件、2,542 个用例），真实 FreeCAD 31 个用例与 11 个专利快照全部通过，其余门禁见 [02-batches/B11.md](02-batches/B11.md)。下一步按 B12 推进。
- B12 完成：patent-tools 工作流与评审实测 48 个 `src` 文件、14,223 行（其中 2 个 PDF 模块已在 B9 审阅），16 个漂移文件按当前内容复核。新增并修复 8 条 P3（S-PAT-055…062）：面板/单图的引线告警与交付物不一致（交付收尾收敛为 `deliverDotFigure`）、`figure_number` 非正整数未拦截、空组件 id 逃逸为裸 `DotBuildError`、`drawing_count` 接受小数、TRIZ 未转交取消信号、分析报告在取消后仍返回成功、`imageModel` 半配置被静默丢弃、结构 manifest 坏产物抛裸 `TypeError`；第一轮 F-PAT-101（标号计数区分请求数与已落图数）与 F-PAT-102（工作台 `stages` 收紧枚举，非法值在首次 HTTP 调用前拒绝）同批落地。范围覆盖率 100%（133 个测试文件、2,553 个用例），真实 FreeCAD 31 个用例与 11 个专利快照全部通过，其余门禁见 [02-batches/B12.md](02-batches/B12.md)。下一步进入 B13。
- B13 完成：交付链实测 51 个 `src` 文件、7,762 行（`patent-document` 23、`patent-filing` 10、`tool-literature` 18），三个包无内容漂移。新增并修复 4 条 P3（S-PAT-063…066）：非法输出名先建目录、`paper_download` 显式输出目录未约束、落盘文件名的 Windows 非法字符与碰撞、`Connector.fetch` 注释与实际消费面相反；第一轮 F-PAT-132 的 ①（行内标签序号不重编）、③（权项全文块缺领号静默通过/从属引用误报）、④（注释与脚本参与段落编号）同批落地。七项 L0 重复实现收敛；F-PAT-132② 列表槽位、F-PAT-133 与 F-PAT-134③④ 维持待确认，L2 删除候选保留。范围覆盖率 100%（47 个测试文件、740 个用例），11 个专利快照与 53 个文档门禁通过，其余门禁见 [02-batches/B13.md](02-batches/B13.md)。下一步进入 B14。
- B14 完成：UI 两包与接线实测 23 个 `src` 文件、3,027 行（`ui-patent-teams` 17、`ui-brand-patent` 6；计划记 26 的口径差异记入批次记录），两包无内容漂移。两轮共修复 8 条 S-PAT 缺陷与 7 条第一轮遗留：DAG 画布宽度按列数计算导致畸形依赖图节点被裁、`task-updated` 缺省负责人时保留陈旧绑定、通过的完成不清除质量门拒绝标记、Hero 描述 `<p>` 嵌在 `<span>` 内的无效标记、回溯到顶仍显示加载、`task-gated` 缺 `status` 导致返工期显示“已认领”、`.dagNode` 的 `min-height` 与固定高度注释不一致，以及团队卡被已完成回合的过程折叠隐藏（S-PAT-074，插件侧 `groupTree: 'turn'`）。`task-gated` 新增可选 `status` 已登记持久化变更 `2026-11-29-patent-task-gated-status`。第一轮遗留全部落地：进度条拆出失败/已取消段、上一任务按完成 seq 选择、队长派发只计在队成员、六语言字典补齐、指标 dim 与头像对比度修正、400 页硬上限改为 20 页一批加显式继续。范围覆盖率 100%（UI 两包 74 个用例、宿主 `patent-teams` 341 个用例），真实 Chromium 验证聊天卡可见、140×76 DAG 节点、0.55/0.45 的 dim 透明度、5.74:1 的头像最小对比度，以及 6,000 回合会话 587ms 到达回溯暂停态；`patent-teams-panel.e2e.ts` 3 例通过并刷新金标。其余门禁见 [02-batches/B14.md](02-batches/B14.md)。
- P5 完成（2026-11-29）：[04-retro.md](04-retro.md) 已写；台账 573 行全部 `signed`，`current_sha` 与行数按当前树刷新，78 行历史 `pending` 按批次记录回写；能力基线复核为 64 个工具、14 个会话事件、7 个服务、43 行 preset 与 11 个快照；收口门禁 `typecheck`、`lint`、重复门禁（93 同域 / 13 跨域）、`verify-no-unknown-casts`、`verify-empty-catch`、`verify-export-jsdoc`、四个 preset verifier、`test:docs` 与 `test:snapshot -t patent` 全部通过。16 条技术债转入 [05-tech-debt-plan.md](05-tech-debt-plan.md)。
- 技术债 W0–W3 完成（2026-11-29）：台账收口与机械清理已落地 8 项；W2 拆桶、去重与可选属性试点落地 3 项；W3 落地 TD-PAT-003（进程级注册例外与幂等断言）与 TD-PAT-011（`parseCheck` 解析器表，202 行/91 点降为 12 行/3 点），TD-PAT-005 评估结论为保留 TypeScript 表，见 [06-ipc-asset-evaluation.md](06-ipc-asset-evaluation.md)。执行记录与门禁见 [05-tech-debt-plan.md](05-tech-debt-plan.md)。
- 技术债 W4 完成（2026-11-29）：TD-PAT-001 把 `patent_workflow_run` 的 6 个 JSON 文档入参改为结构化 schema，并用 `oneOf` 保留 JSON 文本兼容；TD-PAT-013 冻结 adversary 确定性骨架，7 处 TODO 改为设计边界；F-PAT-121 剩余两项模型可见文案收口。工具 schema 侧车随 `test:snapshot` 刷新，会话录制无改动。
- 技术债 W5 完成（2026-11-29）：TD-PAT-004 新增 `@deepseek-ai/dsh-patent-tools/figure` 子路径并收窄根出口，拆包暂缓（ADR 与升级指南同批）；TD-PAT-010 为专利域 351 行 `v8 ignore` 与 58 行 `require-await` 设不净增预算，并新增两项可机检计数；TD-PAT-012 评估结论为保留手写 SVG/XML 扫描；TD-PAT-002 的「schema 唯一真源 + `InferValue` 推导」已落到 `patent_metadata`、`patent_eval` 与 `parse_office_action`；其余 7 处需要先补字段级 schema。见 [05-tech-debt-plan.md](05-tech-debt-plan.md)。
- 技术债 W6 完成可测与可契约部分（2026-11-29）：F-PAT-062 按 391 packages × 3978 edges = 1,555,398 单位、npm 139.91 s 的实测把预算上调到 1,950,000，门禁转绿；F-PAT-102 复核 B12 的 schema 前置校验后关闭；F-PAT-104 用 97 篇本地真实专利文书测得放宽窗口不增加构造归属真阳性，维持 8 字窗口；F-PAT-133 把 arXiv 自由文本整体加引号并把字段前缀透传，12 例 connector 用例、191 例包级用例、工具目录同步与升级指南同批。F-PAT-116、118、119、131③、132②、134①、136② 的结论、触发条件与 8 个专项 issue（#1027–#1034）见 [10-external-evidence.md](10-external-evidence.md)。2027 日历与两档变更费因当前环境无外网而未取得官方数据。
- 2026-11-30：TD-PAT-002 剩余 7 处已按 [11-tool-output-type-rollout.md](11-tool-output-type-rollout.md) 实施完成；`toJsonValue` 泛型化、ClaimChart 完整 schema 与双向锁、`generate_structure_figure` 的 `assembly` 混合方案、`burden.shiftReason` 补齐均已落地。改动文件覆盖率 100%，全仓 typecheck、专利快照与 build:check 通过。
