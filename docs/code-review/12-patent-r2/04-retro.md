# 收口

执行日期：2026-11-29。本文件是专利域第二轮审阅（B0–B14）的收口记录：四条验收标准的对照结论、规模与签收证据、能力基线与门禁结果、剩余风险，以及第三轮应优先处理的事项。第一轮记录见 [11-patent/04-retro.md](../11-patent/04-retro.md)。

## 四条验收标准的结论

| 标准 | 判据 | 结论 |
|---|---|---|
| 代码质量高 | 每批测试与覆盖率、`tsc -b`、`oxlint`、静态校验全绿；本批新增 `v8 ignore` 为 0 | **达成**。B2–B14 的范围内 `src` 文件覆盖率均为 100%；两轮均未新增 `v8 ignore`、`skip`、`@ts-expect-error`、`any` 或 unknown cast；`verify-export-jsdoc`、`verify-no-unknown-casts`、`verify-empty-catch` 全程绿 |
| 无断链 | 运行时 import 命中 `dependencies`；每个 `provideService` 有消费者或书面 waiver；工具数三方一致 | **达成**。F-PAT-122 解除 `patent-teams` 对 `patent-tools` 的依赖；六个接缝服务均有消费者；`verify-tool-catalog`、`verify-module-graph` 与 `verify-preset-tool-refs` 通过，专利域 64 个工具的名称集合与能力基线逐项一致 |
| 能接线 | presets 与装配探针全绿；四个 preset verifier 全绿 | **达成**。`patent-preset-mount.spec.ts` 真实装载 16 个插件行；两个 UI 包在 `web-app/cordis.patch.yml` 挂载且 `slot-catalog` 收录 5 个注册点；`verify-cordis-config`、`verify-agent-preset-config`、`verify-preset-tool-refs`、`verify-preset-mode-baseline` 全绿 |
| 端到端跑通 | 装配探针断言 fiber active、服务同 realm、工具全集一致、门禁拒绝路径生效；`test:snapshot -t patent` 全部通过 | **达成**（关键无 key 路径）。11 个 keyless 回放场景全部通过、321 条其余场景按过滤跳过；真实 API 的端到端评测需 `DEEPSEEK_API_KEY`，不在本轮范围 |

## 规模与签收

- 台账 [00-coverage.tsv](00-coverage.tsv) 共 573 行，**全部 `signed`**；`current_sha` 与行数在收口时按当前树重算，`drift` 由 `first_sha` 与当前 `blob_sha` 重新判定。
- 范围：`packages/patent/` 16 包共 553 个 `src` 文件、122,028 行，测试 124,585 行；`ui-patent-teams` 与 `ui-brand-patent` 共 23 个 `src` 文件、3,524 行。
- 批次实测：B2 37、B3 59、B4 38、B5 54、B6 43、B7 37、B8 37、B9 43、B10 21、B11 60、B12 48、B13 51、B14 23。计划与实际的口径差异（B4 的 atoms 树、B9 的迁出文件、B14 的文件数）逐笔记在各批「范围与口径」。
- 台账回写：B0 生成的 78 行 `pending`（69 个第一轮签字后漂移文件加 9 个未收录文件）在各批审阅后未即时回写状态；本次收口按批次记录逐行改为 `signed`，并补记第二轮批次（B9 13、B12 19、B14 10、B6 10、B2 4、B10 3、B11 6、B13 3、B7 3、B8 3、B3 2、B5 2）。`internal/slop-engine.ts` 已随 F-PAT-122 迁到 `patent-core/src/quality/`，台账路径同步更新。

## 发现分布

第二轮新增 **74 条**：P2 13 条、P3 60 条、P4 1 条，全部已修复并补回归。按批次：B3 13、B5 5、B6 4、B7 9、B8 3、B9 6、B10 7、B11 7、B12 8、B13 4、B14 8。逐条证据与实施记录见 [01-findings.md](01-findings.md) 及各批文件。

第一轮 32 条遗留全部取得处置：实施 20 余条（F-PAT-072、078、079、086、087、088、101、117、120、121、122、131①、132①③④、133 的 PDF 上限与 DOI 归一、134②③、136①③、152、153、154、155、156、157、158），维持现状 3 条（F-PAT-085、103、135，理由见 [03-decisions.md](03-decisions.md)），延后 2 条（F-PAT-118、119），需外部证据 4 条（F-PAT-062、102、104、116），其余（F-PAT-131③、132②、133 的 arXiv 输入分类、134①、136②）随各自专项处理。UI 口径的四项（152、153、154、155）与新增 S-PAT-067…074 同批落地，F-PAT-157/158 的实机测量也已完成。

## 能力基线

基线快照 [00-capability-baseline.json](00-capability-baseline.json) 的各项在收口时复核：

| 项 | 基线 | 收口复核 |
|---|---|---|
| 专利工具签名 | 64 | 与 `docs/tool-catalog.md` 的 64 个名称逐项一致，无缺失、无新增 |
| 公开导出 | 18 包、1,431 个符号 | B4 按批准收窄 atoms 与 builtin barrel（114→16、123→75）；其余包按批次记录的批准差异变化，无未登记增减 |
| 服务 | 7 声明、6 默认发布 | 与源码的 `Context` 声明一致 |
| 会话事件 | 14 | 与源码事件名一致，无缺失 |
| preset 插件行 | 43 | `verify-agent-preset-config` 复核 7 个 preset、213 行 |
| keyless 快照 | 11 | 收口复跑 11 个场景通过 |
| locale 字典 | 1 命名空间 | B14 后 `ui-patent-teams` 八种语言 key 集合一致，`locale-dictionary-parity` 不再豁免 |

已登记的模型可见契约变化：B7 的 `patent_teams_claim_task` 描述、B10 的 `validate_specification` 描述、B14 的 `patent-teams/task-gated` 可选 `status`（持久化变更 `2026-11-29-patent-task-gated-status`）。三者均只影响文案或可选读取，旧记录保持原语义。

## 门禁（收口复跑）

| 命令 | 退出码 | 摘要 |
|---|---|---|
| `pnpm run typecheck` | 0 | 5 个类型门禁通过 |
| `pnpm run lint` | 0 | 9,319 个文件、90 条规则，0 警告 0 错误 |
| `pnpm exec tsx scripts/duplication-gate.ts` | 0 | 仓库级 0 克隆；93 个同域对、13 个跨域对与基线一致 |
| `pnpm run verify-no-unknown-casts` | 0 | 无新增断言；1,385 条既有断言 |
| `pnpm run verify-empty-catch` | 0 | 无新增静默捕获；0 条记录 |
| `pnpm run verify-export-jsdoc` | 0 | 每个包 API 导出均有文档 |
| `pnpm run verify-cordis-config` | 0 | 449 个配置通过 |
| `pnpm run verify-agent-preset-config` | 0 | 7 个 preset、213 行、118 个已校验 |
| `pnpm run verify-preset-tool-refs` | 0 | 561 个引用解析，工具数与模板数一致 |
| `pnpm run verify-preset-mode-baseline` | 0 | 7 个 preset 的 3 种交付模式 |
| `pnpm run verify-tool-catalog` | 0 | `docs/tool-catalog.md` 最新 |
| `pnpm run verify-module-graph` | 0 | 3 个生成物最新 |
| `pnpm run test:docs` | 0 | 30 个门全部通过 |
| `pnpm run test:snapshot -t patent` | 0 | 11 个场景通过、321 个跳过 |
| 构建与逐文件覆盖率 | 0 | 收口复核沿用 B14 的逐文件覆盖率记录；W1 代码改动后重跑 `pnpm run build`，10 个 artifact/check 门通过 |

## 剩余风险

1. **外部证据项已处理可测部分**：F-PAT-062 按 391×3978=1,555,398 单位、npm 139.91 s 的实测上调预算并关闭；F-PAT-102 由 B12 的 schema 前置校验关闭；F-PAT-104 用 97 篇本地真实专利文书测得放宽窗口不增加构造归属真阳性，维持 8 字窗口；F-PAT-133 把 arXiv 自由文本整体加引号并附升级指南；F-PAT-116 的 CNIPR 多页与登录失效仍需真机用例，结论与专项草稿见 [10-external-evidence.md](10-external-evidence.md)。
2. **两条契约项延后**：F-PAT-118（续跑摘要、取消信号、`completed` 对齐）与 F-PAT-119（`attemptId` 强制）需要一次契约评审决定读取方兼容期；W6 已逐条记录保留理由与触发条件，见 [10-external-evidence.md](10-external-evidence.md)。
3. **维持现状三项**：F-PAT-085（组件标号口径）、F-PAT-103（电路结点阈值）、F-PAT-135（法条索引「未核验」分类与 31 个容器条目）。前两项缺真实语料或制图规范；第三项随法条索引专项。
4. **`task-gated.status` 的兼容边界**：更早的持久化记录缺少该字段时，UI 保留任务此前状态（通常是「已认领」）。这是可读兼容，不是本轮可消除的缺陷。
5. **16 条 issue 跟踪的技术债**：见文末与 [05-tech-debt-plan.md](05-tech-debt-plan.md)。其中 TD-010 的源码计数与 issue 正文已有漂移（`v8 ignore` 实测 352 而非 348），按新计数推进，不改历史 issue 正文的原始测量。

## 方法记录

- **远端 CI 补上了本地矩阵的缺口**：B3 的 lint 配置改动让 fork CI 的 `oxlint-contract.spec.ts` staged 用例变红；B6 的 `install.ts` 压缩窗口化与 `legal-knowledge` 同源实现形成跨域克隆；B14 的继续回溯按钮触发 UI 样式规则。三类问题都补进了每批矩阵，后续批次不再只跑包级测试。
- **批次按包切分时要把消费者测试一起跑**：第一轮的这条教训在第二轮继续生效，B14 同时跑 UI 两包与宿主 `patent-teams` 的 341 个用例。
- **能力基线差异要逐批登记，不能只在收口对比**：B7、B10、B14 的模型可见文案与持久化字段变化都在当批登记；收口只复核最终集合，不回放中间差异。
- **台账状态必须随批次回写**：78 行 `pending` 在各批记录里都写了「未改台账」，直到收口才统一回写，导致 README 的「覆盖率 100%」与台账状态短暂不一致。下一轮在每批结束时回写 `status`、`current_sha` 与行数。
- **编号要有单一命名空间**：本轮 S-PAT-001…074 是审阅发现；同期的技术债 issue 正文又从 S-PAT-014 起编到 S-PAT-029，与已修复的缺陷编号相撞。技术债改用 `TD-PAT-001…016`，与审阅发现分开编号。

## 后续

16 条技术债见 [05-tech-debt-plan.md](05-tech-debt-plan.md)：6 条 P2、10 条 P3；按「台账收口 → 机械清理 → 测试与重复 → 语义与生命周期 → 模型可见契约 → 架构与依赖 → 外部证据」七波推进。另有一条特性分支的即时项：当前 `feat/patent-figure-annotation-m0` 分支的「2/3 缩小线宽代理」提交在 `figure-submission.ts` 与 `structure-render.ts` 各写一份图号解析，形成 91 token 克隆并使该分支的重复门禁变红；本分支无此问题，修复随该特性分支合入前完成。

## 命令与结果

上表列出收口复跑的命令；各批次的完整命令、退出码与测试数见 [02-batches/](02-batches/) 下对应文件。文档、目录与快照同步已包含在 B14 与本文件所在的提交内。
