# 专利域技术债修复计划（第三轮）

执行起点：2026-11-29。来源是第二轮审阅期间的独立扫描（tracker [#1008](https://github.com/xujian519/dsh-patent/issues/1008)，子 issue #1009–#1024）。第二轮审阅本身的收口见 [04-retro.md](04-retro.md)。

## 结论与优先级

扫描未发现 P0 / P1 缺陷。16 条技术债中 P2 6 条、P3 10 条；无一条会直接产生错误结论，但前四条会持续放大维护成本：模型入参仍走 JSON 字符串、同一个包承载三层职责、内置原子注册脱离 Cordis 生命周期、IPC 元数据与分类逻辑混放。

建议顺序：先做**台账与编号收口**（已完成大半），再做**五个互不依赖的机械清理**，随后处理测试组织与重复实现，最后才动模型可见契约和包结构。模型可见契约与包结构各有一次不可逆窗口，先取得口径再改代码。

## ID 治理

issue #1009–#1024 的标题使用 `TD-patent-r2-001…016`，正文的「扫描编号」却复用 `S-PAT-014…029`。而 [01-findings.md](01-findings.md) 的 `S-PAT-014…018` 是 B5 已修复的真实缺陷（`llmNode` 取消、子进程计时器、质量账本、图适配器、`safe-path` 文案），两者编号相撞。本文件与后续提交统一使用下表第一列；issue 正文的改名属于 GitHub 共享状态变更，取得确认后一次性执行。

| 本计划 ID | issue | 原扫描编号 | 级别 | 主题 |
|---|---|---|---|---|
| TD-PAT-001 | [#1009](https://github.com/xujian519/dsh-patent/issues/1009) | S-PAT-014 | P2 | `patent_workflow_run` 的 6 个结构化入参仍走 JSON 字符串 |
| TD-PAT-002 | [#1010](https://github.com/xujian519/dsh-patent/issues/1010) | S-PAT-015 | P2 | 10 处渲染函数重复声明输出类型且已分叉 |
| TD-PAT-003 | [#1011](https://github.com/xujian519/dsh-patent/issues/1011) | S-PAT-016 | P2 | `registerBuiltinAtoms` 绕开 `ctx.effect`，无撤销路径 |
| TD-PAT-004 | [#1012](https://github.com/xujian519/dsh-patent/issues/1012) | S-PAT-017 | P2 | `patent-tools` 承载工具壳、附图引擎、工作流原子三层职责 |
| TD-PAT-005 | [#1013](https://github.com/xujian519/dsh-patent/issues/1013) | S-PAT-018 | P2 | IPC 元数据 688 行内嵌在分类器模块 |
| TD-PAT-006 | [#1014](https://github.com/xujian519/dsh-patent/issues/1014) | S-PAT-019 | P2 | 覆盖桶测试文件跨模块混放 |
| TD-PAT-007 | [#1015](https://github.com/xujian519/dsh-patent/issues/1015) | S-PAT-020 | P3 | 工具数量注释与 README 漂移（38/39，实际 40） |
| TD-PAT-008 | [#1016](https://github.com/xujian519/dsh-patent/issues/1016) | S-PAT-021 | P3 | 4 组重复函数体，含跨包专利号归一 |
| TD-PAT-009 | [#1017](https://github.com/xujian519/dsh-patent/issues/1017) | S-PAT-022 | P3 | 324 处可选属性展开样板 |
| TD-PAT-010 | [#1018](https://github.com/xujian519/dsh-patent/issues/1018) | S-PAT-023 | P3 | `v8 ignore` 与 `require-await` 禁用 |
| TD-PAT-011 | [#1019](https://github.com/xujian519/dsh-patent/issues/1019) | S-PAT-024 | P3 | 6 个高复杂度巨型函数，`parseCheck` 决策点 91 |
| TD-PAT-012 | [#1020](https://github.com/xujian519/dsh-patent/issues/1020) | S-PAT-025 | P3 | 手写 SVG/XML 处理，缺依赖评估 |
| TD-PAT-013 | [#1021](https://github.com/xujian519/dsh-patent/issues/1021) | S-PAT-026 | P3 | `adversary` 确定性骨架的 TODO 待定去向 |
| TD-PAT-014 | [#1022](https://github.com/xujian519/dsh-patent/issues/1022) | S-PAT-027 | P3 | 8 处 `as unknown as` 桥接 |
| TD-PAT-015 | [#1023](https://github.com/xujian519/dsh-patent/issues/1023) | S-PAT-028 | P3 | 同名 `extractNumericRanges` 语义不同 |
| TD-PAT-016 | [#1024](https://github.com/xujian519/dsh-patent/issues/1024) | S-PAT-029 | P3 | barrel 再导出结构受 jscpd 阈值反向塑形 |

## 逐条处置

| ID | 证据位置 | 建议结论 | 波次 | 决策点与风险 |
|---|---|---|---|---|
| TD-PAT-001 | `patent-tools/src/tool/patent-workflow-run.ts:341-390`；解析器 `:752-877` | 已落地（2026-11-29）：6 个参数改为结构化 schema，`oneOf` 保留 JSON 文本分支；读取端把字符串归一为数组/对象，`chartTargets` 在边界序列化。字符串分支保留到下一版本 | W4 | 新增结构化用例与 6 个参数层拒绝用例（`ToolArgsError`）；11 个专利快照重放通过，仅工具 schema 侧车刷新 |
| TD-PAT-002 | `patent-metadata.ts:292` 对 `:42`；另 9 处见 issue | 已落地 3 处（2026-11-29）：`patent_metadata` 的 `data` 补 `required` 后由 schema 推导类型；`patent_eval` 的渲染值类型由 schema 推导；`parse_office_action` 无损改为推导。其余 7 处需要先补字段级 schema，见 [09-tool-output-type-proposal.md](09-tool-output-type-proposal.md) | W5 | 实测：`renderMetadata` 直接换 `PatentMetadataOutput` 报 TS2345（schema 的 `data` 未标必填）；补 `required: true` 后即通过。其余 7 处的 schema 把领域字段描述为 `json`/`string`，直接推导会放宽公开类型 |
| TD-PAT-003 | `patent-core/src/atoms/index.ts:89`；调用点 `patent-tools/src/wiring.ts`、`patent-workflow/src/index.ts:157` | 已落地（2026-11-29）：保留进程级全局，JSDoc 与 `patent-core` 两份 README 写明例外；新增「重复调用不新增条目」用例 | W3 | 返回 disposer 会让两个消费方的重复注册互删；B7 已记录「注销会破坏其它消费者」 |
| TD-PAT-004 | `patent-tools/src/index.ts` 136 个导出；`figure/` 无跨包消费者 | 已落地（2026-11-29）：新增 `./figure` 子路径，根出口移除 44 个值导出与 45 个类型导出；拆包另立 ADR 暂缓，触发条件写在 note | W5 | 新入口 `lib/figure.js` 与共享分块；两个仓内测试改导入子路径，插件入口基线减 43 条 |
| TD-PAT-005 | `patent-core/src/ipc/ipc-classifier.ts` 807 行，688 行表 | 已评估（2026-11-29）：保留 TypeScript 表，不迁资产；理由、触发条件与替代处置见 [06-ipc-asset-evaluation.md](06-ipc-asset-evaluation.md) | W3 | 公开数组导出、来源不可记录与失败面扩大三项成本高于审校收益；模块内聚搬迁列为后续机械项 |
| TD-PAT-006 | `misc-coverage.spec.ts` 511 行、`atoms-coverage.spec.ts` 546 行等 | 已落地（2026-11-29）：`misc` 拆为 5 个、`atoms` 拆为 4 个、`graph` 拆为 6 个按模块文件；`service-coverage` 拆为 2 个并抽出共享 harness | W2 | 84 + 13 个用例原样迁移，未改断言；新文件 109 + 13 例通过 |
| TD-PAT-007 | `wiring.ts:2,704`、`index.ts:2,294`、`README.md:2,12,129` | 已落地（2026-11-29）：源码注释改为指向 `docs/tool-catalog.md`，两份 README 的计数改为 40，配对记录已重录 | W1 | 无行为变化；`verify-tool-catalog` 与 `test:docs` 30 门通过 |
| TD-PAT-008 | `ego-session.ts:286-291` 对 `patent-pdf-download.ts:224-229`；`citator.ts:355` 对 `verify.ts:363`；两处搜索辅助 | 已落地（2026-11-29）：`normalizePatentNumber` 只保留 `patent-data` 实现，`patent-tools` 改为导入并从基线删除该 pair；`staleSectionFor` 已在 B8 收敛到 `guideline-view.ts`，两个 FTS 子类已共用 `knowledge-fts.ts` 基类 | W2 | 70 个相关用例通过；重复基线由 93 对降为 92 对 |
| TD-PAT-009 | `wiring.ts` 39 处、`vector-figure-build.ts` 36 处等 | 已落地（2026-11-29）：新增 `defined(key, value)`（`dsh-value`，2 个用例），替换 `wiring.ts` 33 处、`vector-figure-build.ts` 25 处；9 处需要惰性求值的调用保留原三元 | W2 | `patent-tools` 2,553 个用例通过；新增函数无 `as` |
| TD-PAT-010 | 专利域 `v8 ignore` 实测 351（issue 记 348；W3 随 `parseCheck` 的 `assertNever` 兜底删除 1 处）；`require-await` 58 | 已设预算（2026-11-29）：351 与 58 全部带理由，按不净增管理；新增 `lint.patent-v8-ignore` 与 `lint.patent-require-await` 两项计数；同步 `execute` 另立提案，见 [07-suppression-budget.md](07-suppression-budget.md) | W5 | 计数按 tracked 文件复算并与台账精确比对；`execute` 提案跨包，单独评审 |
| TD-PAT-011 | `RuleLoader.ts:235` `parseCheck` 202 行/91 点；另 5 个 | 已落地（2026-11-29）：`parseCheck` 降为 12 行/3 点，10 个检查类型各一个命名解析器，分派表按 `RuleCheckType` 闭合；2026-12-07 残余收口：`lintClaim` 按规则族拆分并锁产出顺序，`validateWorkflowManifest` 按校验域拆分并锁先命中诊断，`scanSvg` 纯函数层拆到 `render-check-element.ts`，`runStageOnce` 只抽输出文本构造并冻结主循环（见下方「TD-PAT-011 残余」） | W3 | 拆分不改判定；69 个 loader 用例原样通过，`RuleLoader.ts` 覆盖率 100%；残余拆分前后相关 spec 原样通过，新增两条顺序用例 |
| TD-PAT-012 | `render-check-scan.ts` 1,059 行等，合计 4,496 行（issue 记 4,652；本次复测 4,499） | 已评估（2026-11-29）：保留手写扫描；解析器只能替换 100–300 行分词，且严格模式会把「未量测」变成整次失败，见 [08-xml-parser-evaluation.md](08-xml-parser-evaluation.md) | W5 | 更正计划原假设：当前发现不按源行号定位，真实成本是容错与几何语义；评估前不替换 |
| TD-PAT-013 | `adversary/review.ts` 6 处、`assessment.ts:12` 1 处 | 已落地（2026-11-29）：采用路径 3（冻结）。7 处 TODO 与 2 处模块自述改为设计边界，`patent-core` 两份 README 的已知限制记录确定性骨架；字段名、置信度数值与输出未改 | W4 | 无模型可见变更，无快照差异；接模型或改名另立口径 |
| TD-PAT-014 | `patent-teams/src/tools.ts:488,494,512,518`；`paper-search.ts:105,141`；`paper-list-sources.ts:68,74` | 已落地（2026-11-29）：新增 `toJsonValue`（`util-values`，100% 覆盖），执行侧改为显式 JSON 转换，渲染侧改为形状守卫；8 处 `as unknown as` 全部移除 | W1 | `verify-no-unknown-casts` 基线由 1,385 降至 1,377；teams 与 literature 532 个用例通过，三个改动文件覆盖率 100% |
| TD-PAT-015 | `patent-core/src/novelty/numeric-range.ts:332`；`patent-tools/src/tool/spec-numeric.ts:41` | 已落地（2026-11-29）：core 侧改名 `findNumericRangeExpressions`，barrel、注释与三个测试文件同步；tools 侧保持 `extractNumericRanges` | W1 | 公开导出改名；129 个相关用例通过，`numeric-range.ts` 覆盖率 100%；能力基线在下一次刷新记录该改名 |
| TD-PAT-016 | `patent-core/src/index.ts:266-267` 注释 | 已落地（2026-11-29）：注释改为「`adversary/index.ts` 持有运行时值，根入口只再导出 API 需要的一项」，不再以规避门禁为由 | W1 | 纯注释；重复门禁保持 0 added（随本波统一复跑） |

## 波次

| 波次 | 内容 | 产出 | 依赖 | 估时 |
|---|---|---|---|---|
| W0 台账收口 | `04-retro.md` 与 README 状态；台账 573 行全部 `signed` 并按当前树刷新；`03-decisions.md` B14 口径去重；能力基线复核；本文件 | 本目录文档 | 无 | 1–2 人日，已完成主体 |
| W1 机械清理 | TD-PAT-007、014、015、016 已落地；TD-PAT-002 因输出泛型缺失转入 W5 | 4 项改动 + 1 项评估 | W0 | 3–5 人日，已完成 4 项 |
| W2 测试与重复 | TD-PAT-006 拆桶文件、TD-PAT-008 去重、TD-PAT-009 帮助函数试点，均已完成 | 3 项改动 | W1 的重复门禁基线稳定 | 5–8 人日，已完成 |
| W3 语义与生命周期 | TD-PAT-003 例外文档与幂等断言；TD-PAT-005 IPC 资产评估；TD-PAT-011 先拆 `parseCheck` | 2 个 PR + 1 份评估 | W2 | 8–12 人日，已完成 |
| W4 模型可见契约 | TD-PAT-001 结构化入参；TD-PAT-013 冻结（不改名）；顺带收口 F-PAT-121 剩余项与 F-PAT-135 | 2 个改动 | 口径确认 | 已完成 |
| W5 架构与依赖 | TD-PAT-004 子路径出口与 ADR；TD-PAT-010 豁免预算；TD-PAT-012 XML 解析器评估；TD-PAT-002 输出类型方案与三工具试点 | 1 个 ADR + 3 份评估/方案 + 出口改动 | W3 的 IPC 评估结论 | 10–20 人日，已完成 |
| W6 外部证据 | F-PAT-062 预算按实测上调并关闭；F-PAT-102 复核关闭；F-PAT-104 以本地语料维持 8 字窗口；F-PAT-133 自由文本加引号落地；F-PAT-116、118、119、131③、132②、134①、136② 给出证据状态与专项 issue（#1027–#1034） | [10-external-evidence.md](10-external-evidence.md) | 外部输入 | 已完成可测与可契约部分，外部数据项阻塞 |

## 门禁矩阵

每批至少执行：

- 包级：`vitest run <变更包>`；`--coverage` 且 `src` 逐文件 100%。
- 类型与静态：`pnpm run typecheck`、`pnpm run lint`、`verify-export-jsdoc`、`verify-no-unknown-casts`、`verify-empty-catch`、`verify-tech-debt-counters`。
- 重复：`pnpm exec tsx scripts/duplication-gate.ts`；涉及基线时用 `pnpm run duplication:baseline` 重生成并在 PR 说明逐对理由。
- 接线：`verify-tool-catalog`、`verify-module-graph`、`verify-cordis-config`、`verify-agent-preset-config`、`verify-preset-tool-refs`、`verify-preset-mode-baseline`。
- 行为：`test:snapshot -t patent`；模型可见契约变更附 schema 前后对比与兼容用例。
- 文档：`test:docs`；`docs/TECH_DEBT.md` 计数变化同步。
- 收口：`build:artifacts` 后 `build:check`。

## 决策点

1. **TD-PAT-001 的兼容窗口**：已执行（2026-11-29）。当前 schema 同时接受结构化值与 JSON 文本，读取端归一；字符串分支保留一个版本。下一版本删除字符串分支时按模型可见变更登记升级指南，并重录快照。
2. **TD-PAT-003 的全局注册**：已执行（2026-11-29）。返回 disposer 会让 `patent-tools` 与 `patent-workflow` 的重复注册互删；B7 已记录该结论。已补幂等断言、JSDoc 与两份 README 的例外说明。
3. **TD-PAT-004 的拆包方式**：已执行（2026-11-29）。`./figure` 子路径已发布，根出口已收窄；拆包暂缓，触发条件（外部消费方、独立发布节奏、共享分块占比）写在 [Agent Note](../../../.agents/notes/implemented/architecture/2026-11-29-patent-tools-figure-subpath.md)。
4. **TD-PAT-005 的资产化**：已评估（2026-11-29），结论为保留 TypeScript 表。公开数组导出、来源记录不可兑现、加载期失败面扩大三项成本高于审校收益；完整理由、触发条件与替代处置见 [06-ipc-asset-evaluation.md](06-ipc-asset-evaluation.md)。
5. **TD-PAT-012 的 XML 依赖**：已评估（2026-11-29），结论为保留手写扫描。实测纠正了原假设：当前复核发现按图元与判据定位，不按源文件行号；替换的真实成本是容错语义与几何代码，解析器只能删除 100–300 行分词。完整候选与触发条件见 [08-xml-parser-evaluation.md](08-xml-parser-evaluation.md)。
6. **TD-PAT-013 的字段语义**：已执行（2026-11-29）。冻结确定性骨架，TODO 改为设计边界，不改模型可见字段名与置信度数值；接模型评估另立产品口径。
7. **W6 外部证据的处置**：已执行可测与可契约部分（2026-11-29）。F-PAT-062 按 391×3978=1,555,398 单位、npm 139.91 s 的实测把预算上调到 1,950,000；F-PAT-102 由 B12 的 schema 前置校验关闭；F-PAT-104 用 97 篇本地真实专利文书的 1,048 个含数字句测出「放宽窗口不增加真阳性」，维持 8 字窗口；F-PAT-133 把 arXiv 自由文本整体加引号，字段前缀仍透传，12 例 connector 用例、191 例包级用例与升级指南同批。F-PAT-116/118/119/131③/132②/134①/136② 需要真机、协议评审、官方公告或产品口径，逐条结论与 8 个专项 issue（#1027–#1034）见 [10-external-evidence.md](10-external-evidence.md)。

## 不做

- 不为消除计数而删除测试、`v8 ignore` 或断言；每条删除需等价行为证据。
- 不新增 `any`、`as unknown`、`@ts-expect-error`、`skip` 或 `v8 ignore`。
- 不把缺陷修复与删除提案混在同一批。
- 不在验证前关闭 issue 或改写 issue 正文的原始测量；测量漂移写在本文件与收口记录。
- 不在评估前替换 SVG/XML 解析器，也不在出口分离前拆包。

## 执行记录（2026-11-29）

W0 已完成：`04-retro.md` 与 README 状态更新；`03-decisions.md` 的 B14 首轮口径标注为被第二轮覆盖；台账 573 行全部 `signed`，SHA 与行数按当前树刷新，78 行历史 `pending` 按批次回写，一处迁出路径同步；能力基线复核为 64 个工具、14 个事件、7 个服务、43 行 preset 与 11 个快照。

W1 已完成 4 项：TD-PAT-007（工具计数与 README 统一为 40，JSDoc 改指生成目录）、TD-PAT-014（8 处双跳断言清零，`verify-no-unknown-casts` 1,385 → 1,377）、TD-PAT-015（core 侧改名 `findNumericRangeExpressions`）、TD-PAT-016（barrel 注释改为设计说明）。TD-PAT-002 暂缓：渲染函数的宽松内联类型是为了接收 schema 推断值，改用 `*Output` 需要先给 `defineTool` 增加输出值泛型或把 10 个输出 schema 精确到字段级，转入 W5 出方案。W1 门禁：`typecheck` 5 项、`lint` 0 警告 0 错误、重复门禁 93 同域 / 13 跨域、`test:docs` 30 门、unknown casts 1,377；129 + 532 个用例通过，改动文件覆盖率 100%。

W2 已完成 3 项：TD-PAT-008（`normalizePatentNumber` 只保留 `patent-data` 实现，基线删除对应 pair；另两组重复已由 B8 的 `guideline-view.ts` 与 `knowledge-fts.ts` 收敛）、TD-PAT-009（新增无断言的 `defined(key, value)`，替换两个热点共 58 处，9 处惰性求值保留原三元）、TD-PAT-006（`misc`、`atoms`、`graph` 三个桶拆为 15 个按模块文件，`service-coverage` 拆为 2 个并抽出共享 harness，用例数不变）。unknown-cast 基线按文件迁移到新测试文件，总数仍为 1,377。

W2 门禁：`pnpm run typecheck` 5 项通过；`pnpm run lint` 0 警告 0 错误；重复门禁 0 仓库级克隆、92 同域对与 13 跨域对匹配基线；`patent` 域与 `util/value` 覆盖率 100%（450 个测试文件、7,778 个用例通过）；`test:docs` 30 门通过；`pnpm run build` 10 门通过。

W3 已完成 3 项：TD-PAT-003（保留进程级全局注册，`atoms/index.ts` 的 JSDoc 与 `patent-core` 两份 README 写明例外；新增重复调用条目数不变的用例）、TD-PAT-011（`parseCheck` 从 202 行/91 个决策点降为 12 行/3 个，10 个检查类型各一个解析器，按 `RuleCheckType` 闭合的分派表；最大的 `keyword_blocklist` 解析器 58 行/18 点；两个重复检查解析器共用下限校验以保持重复门禁为 0）、TD-PAT-005（评估结论：保留 TypeScript 表，见 [06-ipc-asset-evaluation.md](06-ipc-asset-evaluation.md)）。

W3 门禁：`pnpm run typecheck` 5 项通过；`pnpm run lint` 0 警告 0 错误（9,334 个文件）；`patent-rule` 27 个测试文件 565 例、`atoms.spec.ts` 49 例通过；`RuleLoader.ts` 覆盖率 100%；`atoms/index.ts` 在包级覆盖率运行中无未覆盖项；重复门禁 0 仓库级克隆、92 同域对与 13 跨域对匹配基线；`verify-export-jsdoc`、`verify-no-unknown-casts`（1,377）、`verify-empty-catch` 通过；`test:docs` 30 门通过；`pnpm run build` 10 门通过。

W4 已完成 3 项：TD-PAT-001（6 个 JSON 文档入参改为结构化 schema，`oneOf` 保留 JSON 文本兼容；读取端把字符串归一为数组/对象，`chartTargets` 在边界序列化；新增结构化等价用例与 6 个参数层拒绝用例）、TD-PAT-013（路径 3 冻结：7 处 TODO 与 2 处模块自述改为设计边界，`patent-core` 两份 README 的已知限制记录确定性骨架；字段名、置信度数值与输出未改）、F-PAT-121 剩余两项（`query_writing_patterns` 首行改为「返回 N 个模式（库中共 M 个）」；`category` 参数说明按 search/match/category 三种模式区分）。

W4 门禁：`pnpm run typecheck` 5 项通过；`pnpm run lint` 0 警告 0 错误（9,334 个文件）；`patent-tools` 133 个测试文件、2,556 例通过（4 例跳过），`patent-workflow-run.ts` 覆盖率 100%；`patent-core` 109 个测试文件、1,915 例通过，adversary 目录覆盖率 100%；`writing-patterns` 8 个测试文件、112 例通过；11 个专利快照通过（只刷新两个工具 schema 侧车，会话 JSONL 无改动）；`verify-tool-catalog`、`verify-tech-debt-counters`、重复门禁（0/92/13）、`test:docs` 30 门、`verify-export-jsdoc`、`verify-no-unknown-casts`（1,377）、`verify-empty-catch` 与 `pnpm run build` 10 门通过。

W5 已完成 4 项：TD-PAT-004（新增 `src/figure/index.ts` 与 `./figure` 子路径，根入口移除 44 个值导出与 45 个类型导出；新增 `tsdown.config.ts` 双入口与共享分块；`check-workspace-constraints` 认识新产物；插件入口基线减 43 条；ADR 与升级指南同批）、TD-PAT-010（351 行 `v8 ignore` 与 58 行 `require-await` 全部带理由，设不净增预算；新增两项专利域计数并写入台账；同步 `execute` 另立提案）、TD-PAT-012（保留手写扫描，候选、成本与触发条件见 `08-xml-parser-evaluation.md`）、TD-PAT-002（schema 唯一真源方案落地到 `patent_metadata`、`patent_eval` 与 `parse_office_action`；前两者分别补 `required` 与推导渲染值类型，第三者无损；其余 7 处的领域类型无法由现有 schema 无损表达，列入逐工具后续）。

W5 门禁：`pnpm run constraints`、`verify-plugin-entry-exports`（1,300 条基线）、`verify-export-jsdoc`、`verify-upgrade-guides`、`verify-agent-note-format`（790 篇）、`verify-tech-debt-counters`（8 项）与对应 spec 23 例通过；`patent-tools` 的 `config`/`loader-composition`/`scaffold` 10 例通过；`patent-tools` 包级 `tsc -b` 与 tsdown 双入口构建通过（`lib/index.js` 1.22 MB、`lib/figure.js` 2.32 kB、共享分块 339.10 kB）。TD-PAT-002 三工具的补充门禁：`tsc -b packages/patent/patent-tools`、169 例工具测试、改动文件覆盖率 100%、`typecheck` 5 门、`lint` 0 警告 0 错误、`verify-tool-catalog` 与 11 个专利快照通过（输出 schema 不进入请求头，侧车无变化）。

W6 已完成可测与可契约部分：F-PAT-062（`MAX_RESOLUTION_WORK_UNITS` 由 1,134,400 上调到 1,950,000；注释记录 391 packages × 3978 edges = 1,555,398 单位、npm 139.91 s 的实测；spec 新增实测行并把预算边界用例改为 390×5000）、F-PAT-102（复核 B12 的 schema 枚举与零 HTTP 调用用例后关闭）、F-PAT-104（97 篇、155,226 字符的本地真实专利文书；1,048 个含数字句；宽窗口 59 个唯一候选，26 句窄窗口未覆盖，24 句是权项/审查意见/对比文件编号、2 句是行政行、构造归属真阳性 0；维持 8 字窗口）、F-PAT-133（arXiv 自由文本折叠空白、转义反斜杠与双引号后作为 `all:"…"` 短语发送，字段前缀仍透传；12 例 connector 用例与 191 例包级用例通过，两个改动文件覆盖率 100%；工具目录、中文副本、`paper_search.query` 描述与升级指南同批）。其余 F-PAT-116、118、119、131③、132②、134①、136② 逐条记录证据状态、兼容窗口、触发条件与 8 个专项 issue（#1027–#1034），见 [10-external-evidence.md](10-external-evidence.md)；其中 2027 日历与两档变更费因当前环境无外网而未取得官方数据。

W6 门禁：`pnpm exec vitest run scripts/verify-npm-install-layout.spec.ts` 16 例通过；`pnpm exec tsx scripts/verify-npm-install-layout.ts` 退出码 0，1,555,398 / 1,950,000 单位，npm 139.91 s；`tool-literature` 13 个测试文件、191 例通过且 `arxiv.ts`/`paper-search.ts` 覆盖率 100%；`verify-tool-catalog`、11 个专利快照、`typecheck` 5 项、`lint` 0 警告 0 错误、`test:docs` 30 门与 `build:check` 2 项通过。

## TD-PAT-011 残余（2026-12-07 收口）

| 函数 | 结论 | 顺序与行为证据 |
|---|---|---|
| `lintClaim` | 已拆分：编号、引用、权项形式、用语、附图标记、终止符、引用基础 7 个规则族函数；`lintClaim` 只做顺序组合 | `claim-lint.spec.ts` 新增「发现产出顺序」用例，锁定文档内 20 条发现的原始产出顺序，覆盖 numbering、reference、form、wording、step-order、mark、terminator 与 antecedent 各族；原有用例（`summary()` 排序）不变 |
| `validateWorkflowManifest` | 已拆分：manifest 头部、阶段基础、selection、consumes、atom、retry 六个校验域；主循环保持原有调用顺序 | `misc-workflow-manifest.spec.ts` 新增「先命中的校验决定诊断」用例，锁定 id 先于 name、guidelineRevision 先于阶段数组、重复 id 先于未知策略、consumes 先于 retry、正则先于回退目标 |
| `scanSvg` | 已拆分：属性/样式、变换与帧、几何提取等纯函数移到兄弟模块 `render-check-element.ts`；`render-check-scan.ts` 只保留文档序遍历、文字收集与未量测记账 | `figure-render-check.spec.ts` 136 例原样通过；公开类型与 `CIRCLE_GON_SEGMENTS` 由原模块再导出，消费方不变 |
| `runStageOnce` | 冻结主循环：重试、降级、审批门标记剥离与结构化信号共享模块头声明的副作用时序，拆散会把契约分散到多个文件；只抽出重复的输出文本构造 `outputText`。触发条件：新增第二种执行路径、或模块头的副作用时序契约发生变化时重新评估 | `executor.spec.ts` 与 `workflow-degradation.spec.ts` 26 例原样通过 |

门禁：相关 spec 通过（`claim-lint` 48 例、`misc-workflow-manifest` 6 例、`figure-render-check` 136 例、`executor` + `workflow-degradation` 26 例）；结构计数 `structure.long-functions` 227 → 226、`structure.large-files` 122 → 121、`structure.patent-large-files` 19 → 18；`render-check-scan.ts` 由「接受」改为「拆分」。

## 跟踪

- [#1008](https://github.com/xujian519/dsh-patent/issues/1008) 更新为 B0–B14 完成、P5 收口完成，并勾选三条验收；正文的「B0–B4 已完成」改为当前状态。
- 16 条子 issue 保持打开，补 `kind/*`、优先级与里程碑标签；完成后逐条附「证据 + 门禁 + 回归用例」再关闭。
- issue 正文的 `S-PAT-014…029` 改名需一次性执行，避免与审阅发现的 `S-PAT-001…074` 继续混用。
- W6 的 8 个专项 issue 为 #1027–#1034，汇总在[跟踪 #1008](https://github.com/xujian519/dsh-patent/issues/1008)；证据与验收标准见 [10-external-evidence.md](10-external-evidence.md)。
- 本文件是执行台账；每完成一条，在「逐条处置」的结论列追加实际落点与 PR 号。
