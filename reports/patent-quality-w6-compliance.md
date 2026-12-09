# W6 审阅记录：合规门禁、工作流、团队、资产与文档

基线：W5 记录提交。分支 `audit/patent-quality`。范围与派单口径见 `reports/patent-quality-w6-scope.md`（269 文件 / 58,249 行）。

## 1. 总览

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 | 结论 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| S1 | 脚本 OAS 门禁与运行核心 | 5 | 6,058 | 0 | 2 | 6 | 8 | 16 | CONDITIONAL |
| S2 | 脚本门禁 `verify-patent-*` | 22 | 4,722 | 2 | 0 | 10 | 6 | 18 | FAIL(P0 已修) |
| S3 | 脚本评测与运行 | 12 | 3,113 | 2 | 1 | 7 | 8 | 18 | FAIL(P0 已修) |
| S4 | `patent-workflow` 源码 | 23 | 6,519 | 2 | 4 | 5 | 6 | 17 | FAIL(P0 已修) |
| S5 | `patent-workflow` 测试 A | 9 | 5,721 | 0 | 2 | 8 | 4 | 14 | CONDITIONAL |
| S6 | `patent-workflow` 测试 B | 26 | 3,629 | 0 | 0 | 5 | 11 | 16 | CONDITIONAL |
| S7 | `patent-teams` 源码 | 20 | 5,881 | 0 | 1 | 10 | 5 | 16 | CONDITIONAL |
| S8 | `patent-teams` 测试 | 20 | 6,714 | 0 | 1 | 11 | 6 | 18 | CONDITIONAL |
| S9 | 技能、preset 与 preset 测试 | 23 | 3,121 | 2 | 0 | 8 | 2 | 12 | FAIL(P0 已修) |
| S10 | 文档与轻量快照 | 40 | 3,105 | 2 | 0 | 6 | 5 | 13 | FAIL(P0 已修) |
| S11 | 持久化变更记录 | 48 | 2,171 | 0 | 3 | 2 | 5 | 10 | CONDITIONAL |
| S12 | 快照 A：OA 响应与期限 | 20 | 7,495 | 1 | 3 | 4 | 3 | 11 | FAIL(P0 已修) |
| **合计** | | **268** | **58,249** | **11** | **17** | **82** | **69** | **179** | 6 槽 FAIL（P0 已修）/ 6 槽 CONDITIONAL |

主 agent 自查另计：门禁接线复核 3 条（10 条专利门禁全绿）、Web e2e 车道缺口 1 条、快照红 2 次（均当天修复：`response_plan_entries` 重录、recap 改名重录）。

## 2. 主 agent 门禁与车道复核

### 2.1 10 条专利门禁：全部可达且全绿

| 门禁 | 活跃路径 | 实跑 |
|---|---|---|
| `verify-patent-oas-gold` | `ci-fork.yml` 显式 | PASS |
| `verify-patent-law-coverage` | `ci-fork.yml` 显式 | PASS |
| `verify-patent-law-freshness` | `ci-fork.yml` 显式 | PASS |
| `verify-patent-rule-alignment` | `ci-fork.yml` 显式 | PASS |
| `verify-patent-rule-citations` | `ci-fork.yml` 显式 | PASS |
| `verify-patent-core-exports` | `hygiene` → `sharedHygieneGates` | PASS |
| `verify-patent-figure-renderers` | `hygiene` → `sharedHygieneGates` | PASS |
| `verify-patent-team-roster` | `test:docs` → `doc-quick`（`quick: true`） | PASS |
| `verify-patent-team-stages` | `test:docs` → `doc-quick` | PASS |
| `verify-patent-document-output` | `test:docs` → `doc-quick` | PASS |

补充证据：`ci-fork.yml` 的 `node-checks` 显式跑前 5 条（第 65–85 行）；`node-hygiene` 跑 `pnpm run hygiene`（第 442 行，且先 `build`）；`node-checks` 跑 `pnpm run test:docs`（第 169 行）。`run-gates.ts` 中三条 quick 门禁位于 `docSyncLeafGates`，`docQuickLeafGates` 按 `quick === true` 过滤后保留。另跑 4 条 preset 门禁（`agent-preset-config` / `preset-tool-refs` / `preset-divergence` / `preset-mode-baseline`）全部 PASS。

结论：W1 提出的「间接路径是否因 quick 过滤或聚合短路失效」不成立；10 条门禁均在 CI 活跃路径上，且当前全绿。

### 2.2 Web e2e 与 built e2e 车道（域外系统性问题，仅登记）

- CI 的 `node-web-snapshots` 只跑 `pnpm run test:web:built snapshot`；该位置参数按**文件名子串**过滤，只命中 `*.snapshot.ts`（8 个），`apps/web/tests/**/*.e2e.ts`（**284 个**，含 `patent-teams-panel.e2e.ts` 93 行）不在 CI 执行。
- `node-artifacts` 的 `pnpm run test:built -- --family e2e` 带 `continue-on-error: true`，是观察车道，不阻断合并（workflow 注释自认「defects only this lane can see … stay non-blocking until they are fixed」）。
- 影响：`patent-teams-panel.e2e.ts` 只在本地 `pnpm run test:web` 时执行。专利域专用 e2e 仅此一个，故专利域自身损失有限；但「e2e 全线无阻断车道」需要产品决策（W7 Wave 1 候选）。

### 2.3 快照车道：分支曾为红，已修

主题为「hand the adversary model structured response-plan entries」的修复给答复计划原子增加了模型可见输出，但未重录 `snapshots/session/patent-oa-chain/session.v4.jsonl`。`patent-oa-chain` 回放失败（新增 `response_plan_entries` 块），并按仓库规则「模型可见变更必须更新无密钥快照」构成硬规则违反。

修复：`DSH_SNAPSHOT=refresh` 重录该场景（仅 workflow-run 恢复状态增加该字段，另有 5 处 `durationMs` 波动值随刷新更新），11 个专利场景回放全绿。同日晚些时候 W6-S4-01 把 recap 记录改名为 `__recap`，又让 4 个 recap 场景转红；已按 S12-01 重录并改名 8 个期望文件，11/11 与 corpus 门重新通过（提交主题：re-record the four recap scenarios for the recap run id）。

### 2.4 文档门禁：分支曾为红，已修

`pnpm run test:docs` 有两条失败，均为本次审计自身引入：

1. `verify-repository-references`：`reports/patent-quality-*.md` 用裸 commit hash 指名提交，仓库规则要求「当前文件用相对链接、历史引用用 tag 或 PR 号」。已改为按提交主题指代（`patent-quality-baseline.md` 同时记录本次修复）。
2. `verify-tech-debt-counters`：W4/W5 的 P0 修复使 `patent-workflow-run.ts` 1453 → 1456、`wiring.ts` 920 → 927，并让 `tool/internal/workflow-helpers.ts` 768 → 804 越过 800 线。已同步 `docs/TECH_DEBT.md` 的两个计数（`structure.large-files` 122、`structure.patent-large-files` 19）、两处上限与新增的 `workflow-helpers.ts` 裁定行。

## 3. 各槽发现

### S7 `patent-teams` 源码（20 文件 / 5,881 行）

结论 CONDITIONAL：审批门 fail-closed 成立，锁/定时器/成员生命周期未发现泄漏型缺陷；问题集中在「工具层有门禁、文件层没有」与故障隔离。

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S7-01 | `src/members.ts:81-103`；`src/task-ops.ts:619-659` | P1 | 状态目录在 workspace 内且成员持有 `write`/`edit`/`bash`，可直接改 `team.json` 完成任务、伪造 inbox 消息，绕过 attempt 能力与质量门禁；门禁对违约成员只是 advisory |
| S7-02 | `src/members.ts:430-433` | P2 | `spawnMember` 用 `restrictableNames()` 过滤 deny，而 `deny` 本接受任意名；captain scope 自有工具可能被静默放过 |
| S7-03 | `src/team-lock.ts:183-189` | P2 | `team.json` 开 `directWriteFallback`，Windows 上可退化为非原子直写，读到半截文件即整队不可用 |
| S7-04 | `src/state.ts:256-271` | P2 | `scanTeams` 无逐条容错，一个坏 `team.json` 让 workspace 全部团队工具失败 |
| S7-05 | `presets/patent.patch.yml:375-379` | P2 | preset 硬开审批开关，与 base 的 `danger-full-access → approval: never` 冲突，该模式下建队/收口 100% 失败且未声明 |
| S7-06 | `src/mailbox.ts:279-289,318-333` | P2 | 投递成功即 ack；turn 被中断时消息从邮箱消失；崩溃窗口重投无按 id 去重 |
| S7-07 | `src/service.ts:472-511` | P2 | `delete` 的 retired 快照与归档分属两把锁，期间新增成员逃过 retired 名单 |
| S7-08 | `src/status-view.ts:61-63` | P2 | `patent_teams_status` 不是只读：captain 视角会 kick 调度并冷启动成员；该调用未包 `kickAfterPersist` |
| S7-12 | `src/task-ops.ts:667`；`status-view.ts:87-109` | P2 | 任务 `output` 无长度上限，状态文件与 status 载荷无界增长，每次完成同步全量评估 |
| S7-14 | `src/member-runtime.ts:247-275` | P2 | 变更已落盘后 quiescence 失败仍返回失败，重试得到二次错误 |
| S7-16 | `src/tools.ts:245-256`；`src/service.ts:190,470` | P2 | 审批门在工具层，`ctx.patentTeams.create/delete` 仍是公共方法；未来第二消费者会静默绕过审批 |
| S7-09/10/11/13/15 | `status-view.ts:154-197`、`team-activity.ts:49-108`、`approval.ts:24-33`、`scheduler.ts:41-57`、`team-access.ts:156-167` | P3 | 读即 ack、`close()` 谎报变化、`outcome` 无消费者、import 位置、每次调用全量扫描 |

负向发现（已核且成立）：审批四态全覆盖、仅 `allowed-once` 放行；`serialize` 的 `finally` 覆盖抛错/abort/dispose，无锁泄漏与锁序反转；调度器无定时器，`TeamActivity` timer 随 `ctx.effect` 清理；12 处 `writeTeam` 全在团队锁内，append 与重写互斥；`sanitizeKey` 处理路径穿越；任务状态机与 `attemptId` 校验正确；12 个工具名在常量/注册/README 三处一致；包内 19 文件 / 347 用例通过。

### S1 脚本 OAS 门禁与运行核心（5 文件 / 6,058 行）

结论 CONDITIONAL：阈值与权重全部外置到 `gate.yaml` / `problem-space.yaml`，分数由原始观测现算，跨被测面/跨检索/跨协议版本比较全部硬拒绝，缺基线以 exit 1 退出——未发现恒真或空输入放行。问题集中在「判据之间的缝」。

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S1-01 | `scripts/patent-oas-gate-core.ts:1557,1782,1873` | P1 | `comparisonSettingProblems` 只比被测面/协议摘要/检索环境，不校验 `runsPerCase`；N=1 记录可与 N=3 基线比较，噪声容限静默退化为 `maxDrop`；`--accept` 亦可用更少运行覆盖基线 |
| S1-02 | `scripts/patent-oas-run-core.ts:856-870` | P1 | 复用 `--work-dir` 时 round 1 不清空目录，round≥2 才删陈旧 `deliverable.md`/`agent.log`；agent 退出 0 而未落产物会读到上次证据并「成功」打分 |
| S1-03 | `scripts/patent-oas-protocol.ts:96-103` | P2 | rubric 正文进入评估提示词却不进 `evaluationDigest`，改 rubric 后 `--write` 即绿，基线含义已变而无记录 |
| S1-04 | `scripts/patent-oas-gate-core.ts:2184,2059` | P2 | workflow 面判定只覆盖 33 个节点中的 7 个，且无配置豁免时连「未参评」都不打印 |
| S1-05 | `scripts/patent-oas-run-core.ts:1067-1113` | P2 | CLI 静默忽略未知/写错形式的开关（`--case=x` 等），回落为全量采集（159 次调用、约 1 小时预算） |
| S1-06 | `scripts/patent-oas-gate-core.ts:683-689` | P2 | `loadGold` 不校验 `statement` 非空（轮次 statement 校验了），空任务仍被评分 |
| S1-08 | `scripts/patent-oas-gate-core.ts:1504,1226` | P2 | 终局维度不查重复 index（逐轮查了），重复即双计权重；两份维度校验已漂移 |
| S1-09 | `scripts/patent-oas-run-core.ts:262,999` | P2 | `caseIds: []` 在 `planRun` 与 JSDoc 中语义相反，调用点各自补偿 |
| S1-07/10/11/12/13/14/15/16 | `gate-core.ts:1084`、`run-core.ts:413,126,145`、`gate-core.ts:2063,1533`、`run-core.ts:1123`、`gate-core.ts:1692` | P3 | 抛错而非报告、文件边界强转、token 少算、JSDoc 脱钩、`first()` 类型锚点、无消费者导出、`HOME` 缺失落相对路径、`baselines` 缺「绑定 ≥1 case」检查 |

负向发现：空记录必 below-floor；缺基线 exit 1；`goldDigest` 对顺序不敏感、对内容敏感；跨设置比较全部拒绝；子进程超时先 SIGKILL 再抛错；产物缺失/为空/超限/非法一律点名抛错不折 0 分；执行者提示词不含 rubric；184 条 spec 全绿。

待裁决：① `runsPerCase` 差异是硬拒绝还是仅 `--accept` 拒绝；② 两条工作流基线为 N=1，与「比较至少 3 次运行」的预注册协议冲突（补到 3 次成本约 3 倍）；③ rubric 正文是否折入 `evaluationDigest`（需迁移窗口）。

### S2 脚本门禁 `verify-patent-*`（22 文件 / 4,722 行，12 条门禁）

结论 FAIL（已修两条 P0）：门禁判据本身无「无条件恒真」，但存在一类系统性问题——**缺失输入被当成满足条件**。范围修正：`scripts/verify-patent-*.ts` 实为 12 条门禁 + 10 个 spec（本文件早前按 13 条派单，多算的那条不存在）。

#### P0（当天修复）

| ID | 位置 | 症状 | 修复 |
|---|---|---|---|
| S2-01 | `scripts/verify-patent-document-output.ts:76-88` | 模板根消失、全部 `example.html` 消失、或新增无样例模板时打印「0 份文书通过」并 exit 0 | 新增 `templateCorpusProblems()`：模板根缺失、任一模板目录缺 `example.html`、样例集为空三者均 exit 1；`main` 另加空集合守卫 |
| S2-02 | `scripts/verify-patent-rule-alignment.ts:726-729` | `corrections[].sourceAbsent.dir` 指向不存在目录时 `walkText` 返回空集，勘误锁静默失效 | 目录不存在改为一条问题（点名 id 与路径），不再当作通过 |

两条均补了负向用例（缺样例必红、缺目录必红），并复跑两条门禁确认当前树仍通过。

#### P1/P2（登记）

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S2-04 | `verify-patent-rule-alignment.ts:805-814` | P2 | 链接声明「第 X 款」而规则只引到「条」时单向放宽；实测 `EX-PRC-002`、`P-PRC-004` 两处共 3 例处于该状态 |
| S2-05 | `verify-patent-rule-alignment.ts:570-573` | P2 | 13 条 `kind: source` 链接只证明字符串存在；一条锚点本身是「不在本判定中」的免责声明 |
| S2-07 | `verify-patent-core-exports.ts:129-134,199-207` | P2 | `@public` 无理由/预算/期限，585 个导出中 162 个带标记、62 个包外零消费者、100 个冗余 |
| S2-08 | `verify-patent-authority-eval.ts:617-625` | P2 | 逐探针严格相等 + 35 个 required 全 valid，0.98 阈值不可达（恒为 1.0） |
| S2-09 | `verify-patent-figure-renderers.ts:36-45` | P2 | 8 个硬编码路径的封闭清单，新增渲染器/适配器永不受检（spec 还把长度钉成 8） |
| S2-10 | `verify-patent-authority-closeout.ts:168` | P2 | 用 `problem.includes('rules')` 中文子串推断规则引用结果，自身从不调用 `checkPackagedRuleCitations()` |
| S2-12 | `verify-patent-authority-{eval,closeout}.ts` | P2 | 两条报告型门禁未进 `run-gates`，默认不比对已提交报告，只靠 spec 兜底 |
| S2-03/06/11/13/14/15/16/17/18 | `rule-alignment.ts:712`、`rule-citations.ts:180`、`authority-closeout.ts:80-95`、`rule-citations.spec.ts:18`、`team-roster.ts:195`、`team-stages.ts:109`、`document-output.ts:85`、`oas-gold.ts:225`、`law-coverage.ts:65` | P2/P3 | `corrections` 无下限、规则语料无下限、两行指标写死、spec 只测 ok、名册无场景下限、阶段 id 静默丢弃、失败文案不可行动、`--write` 先盖章后校验、覆盖口径文案像官方测量 |

负向发现：`oas-gold` 缺基线 exit 1；`law-freshness`/`law-coverage` 缺行 fail-closed；`team-stages` 空行显式报错；`core-exports` 空消费者 throw 且拒绝 `export *`/namespace 背书；`figure-renderers` 空文件 throw；规则加载错误并入失败；`templates`/`manifests`/`computations` 清空分别产生 13/8/22 条问题；12 条门禁当前全绿，10 个 spec 80 例通过。

系统性提示：12 条门禁中只有 `oas-gold` 的 spec 调用 `main()` 断言退出码，其余只测纯函数——S2-01 恰好住在无人测试的 CLI 包装里。建议后续把「空语料/缺文件 ⇒ exit 1」统一补进程级用例。

### S3 脚本评测与运行（12 文件 / 3,113 行）

结论 CONDITIONAL：度量输出确定、幂等、与 cwd 无关；评测基线被 `gate.yaml` 真实读取、缺失即 exit 1。问题集中在门禁的失败面与受版本管理的证据。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S3-02 | `scripts/patent-authority-metrics.ts:446-469` | **P0**（按硬条件④升级） | `scanFiles` 的 `catch { return }` 把读不到的目录读成空集，而 `verify-patent-law-coverage` 只要求 `unresolved === 0`：扫描根改名/权限失败/过滤段收窄都会让 CI 门禁读绿 | **已修**：读不到即抛错并点名目录；另加 100 文件下限（`MIN_SCANNED_FILES`）与负向用例 |
| S3-03 | `scripts/patent-authority-metrics.ts:721-727` | **P0**（按硬条件④升级） | `--verify-hashes` 在全部载体 `unavailable` 时仍打印「哈希全部一致」 | **已修**：第三态文案「哈希未校验：N 个载体不可用」 |
| S3-01 | `reports/patent-authority-metrics.{json,md}` | P1 | 已提交副本在 HEAD 上即与重新生成的内容不一致（66 行：2 条规则文本 + 64 处行号），文档给出的 `--check` 命令必然红；且没有任何门禁读这份文件 | **已修**：重生成并提交；`--check` 与覆盖门禁均通过 |
| S3-04/05/06 | `metrics.ts:718`、`:405-427`、`metrics.spec.ts` | P2 | 两次 `writeFileSync` 非原子；`部门规章` 用「其余全部」兜底且 `extent.paths` 解析后未用；`run()`/`--check`/幂等零覆盖 | 登记 |
| S3-08/09/10/11 | `patent-plan-shadow-report.ts:178-214` | P2 | 214 行零测试、无入口守卫、`--json` 空集输出非法 JSON、Windows glob 分隔符未归一、空 case 根 exit 0 | 登记 |
| S3-12/13/14 | `rehearse-patent-amendment.ts:39-77`、`patent-oas-corpus.ts:29-30` | P2/P3 | 缺文件抛 ENOENT 而非报步骤失败；子串探针；计划件数硬编码 5 使缺口永远不可收敛 | 登记 |
| S3-07/15/16/17/18 | `metrics.ts:59`、`patent-oa-retro.ts:370`、`patent-oas-concision.ts:19`、`run-patent-oas.ts:100` | P3 | 机器相关默认路径、哈希证据不落盘、CLI 未测、匿名化正则无负例、预算表命名、退出码分支未测 | 登记 |

负向发现：输出无时间戳/主机名/绝对路径，集合全序排序；cwd 无关；三条基线缺失即 exit 1；语料校验的反例齐全；`run-patent-oas` 产物落 `.artifacts/`（已 gitignore）。

### S4 `patent-workflow` 源码（23 文件 / 6,519 行）

结论 FAIL（两条 P0 已修）：状态机与持久化**读侧**（严格逐字段校验、原子写、内容寻址、审批标记不落共享 state）质量高；**写侧身份与覆盖语义**是系统性弱点。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S4-01 | `workflow-store.ts:310-316`；`tool/patent-workflow.ts:234` | **P0** | recap 与 run 对同 caseId + manifestId 解析出同一 runId，recap 覆盖暂停运行的 `interrupted`/`recovery`，续跑读到「非中断记录」后静默整次重跑（重复计费、数据已丢） | **已修**：recap 写 `<base>__recap`，新增「暂停记录跨 recap 不被覆盖」回归用例 |
| S4-07 | `presets/patent.patch.yml:475-544` | **P0**（跨槽） | `patent_workflow_run` 对被拒/暂停/降级运行仍返回 `ok:true`，7 条交付证据只核 `ok`+`manifestId`，未批准的分析可照常渲染成交付件 | **已修**：7 条证据加 `completed:true`；`patent-preset.spec.ts` 同步断言 |
| S4-02 | `patent-core/src/graph/checkpoint.ts:191-225` | P1（跨槽） | 图检查点恢复不比较 `resumeFrom.graphId` 与 `opts.graphId`；本包 manifest 侧 `restoreRun` 是严格校验的对照 | 登记（归属 patent-core） |
| S4-03 | `workflow.ts:337,647,673-727` | P1（契约） | 取消以抛错结束，`assembleRunResult`/`persist` 不执行，已完成阶段的付费产出与恢复点一并丢弃；是既有契约（README + 测试钉住） | 待裁决 |
| S4-05 | `workflow.ts:202-231` | P1 | 续跑用本次 `ctx.input` 覆盖恢复态而不比对材料摘要；证据账本按新摘要、`recovery.materials` 保留旧摘要，同一记录两个来源矛盾且不报错 | 登记 |
| S4-06 | `workflow-helpers.ts:351-358` | P1 | 恢复点仅在 `approvalGrants` 非空时读取，而 preset 开启 `approveStageGates` 时拒绝 `approveStageIds`：生产配置下恢复协议是死代码，每次暂停都整次重跑 | 登记 |
| S4-04/08/09/10/11 | `workflow.ts:98,302,400-406`、`index.ts:289-320`、`flexible-plan.ts:352-372`、`worker-contract.ts:341-349` | P2 | recap 审批门由 executor 代填且不可区分；`revisions.after` 跨阶段串味；轮次计数不清零 + plantask 双 owner；`flexible_plan` 生成的 manifest 不带 `consumes`；`allowedTools` 注释与运行时相反 | 登记 |
| S4-12…17 | 多个位置 | P3 | 16 个无生产消费者导出（`FlowGraph` 系约 215 行可下线）、并行组中断留下后续 state、六个事件缺 `@mode`、两处模块级可变状态、`caseType` 撞车、`complete()` 把未执行阶段标 confirmed | 登记 |

manifest 对照：8 个内置 manifest 与技能/preset 一一对应；`patent_patentability_v1` 与 `patent_novelty_v1` 共用 `caseType: novelty_search`（S4-16）。

### S9 技能、preset 与 preset 测试（23 文件 / 3,121 行）

结论 FAIL（两条 P0 已修）：16 个技能里的 40+ 工具名全部能在注册表定位，不存在「指向不存在工具」；但**工具存在、参数不存在**，且参数级没有任何门禁（`verify-preset-tool-refs` 只核名字）。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S9-01 | `skills/patent/patent-oa-response/SKILL.md:12`；`patent-invalidation-defense/SKILL.md:12` | **P0** | 技能教模型给 `schedule_create` 传不存在的 `at`，并漏掉必填 `rrule`/`target`：每个 OA 答复/无效答辩的期限提醒步骤都会被 schema 拒绝 | **已修**：改为 `DTSTART;TZID=…` + `RRULE:FREQ=DAILY;COUNT=1` 的一次性规则，并写明 `target` 取值 |
| S9-02 | `presets/patent.patch.yml:475-544` | **P0** | 与 S4-07 同一处：交付证据只核 `ok`，中断/降级运行放行 | **已修**（同 S4-07） |
| S9-03 | `skills/patent/patent-quality-gate/SKILL.md:16` | P2 | 即使补 `completed`，也不证明 `spec_check`/`enablement_report`/`claim_breadth` 通过（它们只写 state 键、不置 degraded） | 待裁决 |
| S9-04 | `patent-quality-gate/SKILL.md:19` | P2 | 「不传 `min_font_mm` 则不判字高」与本部署 `figureMinFontMm: 4.23` 兜底相反 | **已修**：改为「不传即按部署下限判定」 |
| S9-05 | `patent-document-polish/SKILL.md:50` | P2 | 附图索引被写成按案件隔离，实为工作区根一份且检索不按案件过滤（跨案取证风险） | **已修**（文档）：写明跨案件共享并要求按本案前缀筛选；设计归属待 W7 裁决 |
| S9-06 | 三个期限技能 | P2 | `patent_deadlines`/`patent_fees` 的 `patentType` 是连字符，同提示词其他工具用下划线，技能不写枚举值 | **已修**：三处补 `invention` / `utility-model` / `design` |
| S9-07 | `presets/patent.zh.md:77` | P2 | 中文指南「15 个预设内技能」与 16 不符，且计数守卫正则漏掉该写法 | **已修**：改为 16，正则放宽为 `(\d+) 个(?:预设内)?技能` |
| S9-08 | `patent-fact-check/SKILL.md:21`；persona | P2 | `law_verify` 是 6 种判定，技能与 persona 都写「五种」 | **已修**：两处改「六种」 |
| S9-09 | `presets/patent.patch.yml` | P2 | 技能反复引用的 6 个配置键（`approveStageGates`、字号两键、`qualityGate`、`coverageThreshold`、`structureFigureEnabled`）零测试断言 | 登记 |
| S9-10 | `apps/web/tests/patent-teams-panel.e2e.ts` | P2 | CI 的 web 作业只跑 `test:web:built snapshot`（文件名过滤），该 e2e 永不在 CI 执行 | 登记（见 2.2） |
| S9-11/12 | `patent-team-composition/SKILL.md:255`、`patent-quality-gate` 降级表 | P3 | 未点名 `patent_teams_archive`；降级表缺 cnlaw MCP 一行 | 登记 |

负向发现：40+ 工具名 100% 可定位；阶段 id（28 个）、manifest id（8 个）、`patent_workflow_run` 参数、团队 14 角色/15 worker/状态机、26 个 `wp-*`、13 个模板 id、`matter_log_append`/`verify_patent_figure` 参数均与实现一致；`patent-preset.spec.ts` 不是纯字符串断言（解析 YAML、对 `manifest.json`/规则资产/依赖闭包做交叉核验），`patent-preset-mount.spec.ts` 真实启动组合；无「preset 挂载缺服务」。

### S5 `patent-workflow` 测试 A（9 文件 / 5,721 行）

结论 CONDITIONAL：零模块 mock、拒绝路径密集（约 150 条 `code`/消息断言）、恢复协议逐条前置条件、制品写后不可变被真实篡改验证；问题在「关键门禁只认证了一条弱路径」与一处可复现的顺序依赖。

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S5-01 | `patent-workflow/src/artifacts/review.ts:58-62`；`presets/patent.patch.yml:319-323` | P1（安全边界，超时间盒降级） | shipped preset 配了 `figureApprovalIssuer` 而 `figureApprovalKey` 只在注释里要求注入；无密钥时 `putApprovalReceipt` 写未签名 receipt、校验方不验签——模型可自造 `figure_review@<digest>` 通过附图交付审批。修复需密钥管理/预设语义变更（M），按计划时间盒规则降 P1 |
| S5-02 | `workflow.ts:337,673-727` | P1 | 取消只有「抛错」断言：运行记录与恢复点全丢、已计费阶段作废；与 S4-03 同一契约缺口，测试侧无「取消后记录」用例 |
| S5-03 | `workflow-retry.spec.ts:610-688` | P2 | 回退耗尽（`outcome: exhausted`）被钉成 `completed=true` + `degradedSteps=[]`，下游会把 completed 读成「无未闭合缺口」 |
| S5-04 | `workflow.spec.ts:53-61` | P2 | recap 由 executor 填门 → `completed=true` 被钉住，测试不区分「已审批」与「已收口」 |
| S5-05 | `patent-core/src/graph/checkpoint.ts:191-231` | P2 | 跨图恢复无 `graphId` 校验（与 S4-02 同源），本包无图入口，登记给 patent-core |
| S5-06 | `manifest-atoms.spec.ts:122-136` | P2 | 把 11 个 stub 原子注册进全局注册表且无 disposer；`--sequence.shuffle` 6 次 3 红（`expected [] to deeply equal [...]`），顺序依赖可复现 |
| S5-07…10 | `workflow.spec.ts:64-157`、`flexible-plan.spec.ts:64-576` | P2/P3 | Proxy 读取次数钉死稀疏数组（类型上不可达的防御分支）、`toThrow(FlexiblePlanError)` 不验错因、并行组「洞」用例只断 `stages.length`、`||` 真值断言 |
| S5-11…14 | `workflow-recovery.spec.ts:157`、`artifacts-acceptance-reader.spec.ts:572`、`service.spec.ts:123`、多处 | P3 | 「只有门暂停可续跑」未标为有意限制、EISDIR 原样逃逸被钉、用例名与实现不符、全局注册表就地改写 |

负向发现：零 `vi.mock/spy`、零 `.only/.skip/todo`、零空断言；真 `Context`+`ApprovalService`+`Session` 组合；`putArtifact` 0444 与同 digest 冲突检测经真实篡改验证；审批门逐门放行有实现与测试；9 文件 251 用例全绿（整包 446）。

### S8 `patent-teams` 测试（20 文件 / 6,714 行）

结论 CONDITIONAL（单个 BLOCKER 归口源码槽）：状态机、错误码族、能力迁移、门禁十种判定、调度七种竞态回滚、真实 Loader 组合都是强防线；3 轮全绿、无 flaky。

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S8-01 | `member-tools.spec.ts:46-67`；`loader-composition.spec.ts:143-149` | P1（与 S7-01 同一处，归口源码槽） | 测试把成员 `write`/`edit`/`bash` 逐项钉为契约，而「直接改 `team.json` 绕过 attempt 能力与质量门禁」零防线、零反例；修复需沙箱或完整性记录（M），超时间盒降 P1 |
| S8-02 | `tools.spec.ts:494-561`；`approval.spec.ts:106-111` | P2 | 审批 fail-closed 只有 seam 单测；工具层缺 `unavailable`、组合层零用例（出厂 preset 两开关均开） |
| S8-03/04 | `state.ts:256-271`；`team-lock.ts:183-189` | P2 | `scanTeams` 坏文件无用例（一个坏 `team.json` 使全部团队工具失效）；`directWriteFallback` 只外包给共享库，本包不钉调用选项 |
| S8-05/06/07/08/09/10/11 | `member-runtime.ts:247-275`、`state.ts:294-303`、`status-view.ts:61-197`、`scheduler.ts:397`、`events` 发射点、`tools.ts:433-560` | P2 | 提交后失败语义无用例；一队长多队歧义不可收口；`status` 读即 ack 被钉但未入文档、派发副作用零断言；`untrackMember` 无用例；9 类事件 7 类零断言；`tool-contract` 只覆盖 6/12 工具且无非法参数用例 |
| S8-12…18 | 6 个 spec 与 `support/service-harness` | P3 | 临时目录泄漏（≈235 目录/轮）；依赖共享写库内部清理策略；两处固定 sleep；误导性用例名；captain 可经 service 把 pending 写成 claimed；正文本只读句未钉 |

负向发现：状态转换表全量、attempt 六类判定、质量门禁十种判定、调度五种回滚、邮箱租约与 ack 幂等、成员回收与 retired guard、真实 Loader/HMR 销毁、12 工具渲染逐字；3 轮 347 用例全绿。

### S11 持久化变更记录（48 文件 / 2,171 行）

结论 CONDITIONAL：12 条记录与 schema、当前代码、双语**四方同源**（15 个 patent 根 digest 逐根相等、零「代码做了没记录」、12/12 双语机器块字节相同）；但两条仓库级生成物门禁在 HEAD 上红，其中一条为本分支之前即存在的历史分叉。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S11-01 | `docs/persistence-changes/2026-11-22-v023-alpha1-sync.md:30`；`2026-11-24-session-auto-resume-source.md:30` | P1（跨域，非本分支引入） | 两个记录对 `event:agent/inbox/spliced` 等 4 根声明同一 `previous` → `verify-persistence-changes` 报 fork，`doc-sync` 红。已在分支起点复现同一 fork，确认早于审计；修法是把较晚记录（auto-resume）的 4 处 `previous` 重指到 sync 并复跑 | 登记（交 W7/合并 owner） |
| S11-02 | `docs/persistence-schema.json:831` 等 4 文件 | P2 | 生成物因 alpha.4 合并后未重生成而 stale（实测仅 1 行源码行号差异，patent 根 digest 零变化） | **已修**：`gen-persistence-catalog` 重生成；`verify-persistence-catalog` 通过 |
| S11-03 | `workflow-store.ts:209-278` | P1 | `parseWorkflowRunResult` 不读 `planId`：磁盘有、载入即丢，与 `2026-12-02-patent-plan-id` 的「缺失=计划编译关闭」主张不一致；无往返测试 | **已修**：`patent-core` 新增 `parsePlanId()`，store 读回并校验形状；补往返用例 |
| S11-04 | `patent-teams/src/event-types.ts:62,87` | P1 | 落盘事件的 `status` 声明为裸 `string`（同包已有闭集 `TaskStatus`），增删状态值不改变 digest、不触发登记；`2026-11-29` 正是这类变更 | 登记（需后继记录） |
| S11-05…10 | `2026-10-22-...revisions.md:38` 等 | P3 | 正文枚举不完整、多根只解释两处、验证证据未覆盖写入方、9 个专利根只在基线记录中承认、措辞略强于实现、`description` 全为脚手架句 | 登记 |

负向发现：12 条记录分类决策全部合规；`ignorable` 双向语义、回放归一化、`truncated` 抛错、`warnings` 保留四条兼容性主张逐条回代码成立；`patent/workflow-run` 8 次递进与 `patent/model-call` 3 次递进链首尾相接。

### S10 文档与轻量快照（40 文件 / 3,105 行）

结论 FAIL（两条文档 P0 已修）：`patent-workbench-tasks.md` 的 13 包 / 11 挂载行 / 16 技能与磁盘完全一致，ADR-001 与实现一致；漂移集中在 `docs/patent-mode-design.md`，快照侧的问题集中在「输入已与 manifest 脱节」。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S10-001 | `docs/patent-mode-design.md:245,296,318,375` | **P0** | 设计稿仍把 docx 交付写在 officecli/document-processing 通道，而 `deliveryGate` 只挂在 `render_patent_document` 与 `build_patent_filing` 上——按设计稿执行会绕过全部交付门禁 | **已修**：四处改为 `render_patent_document`（html/pdf）/ `build_patent_filing`（提交格式 docx），officecli 只保留 tracked-changes 修订 |
| S10-002 | `docs/patent-mode-design.md:453` | **P0** | 「当前状态」段承诺未转录条目「不放行」，实际 `unverified`/`notIndexed` 默认 `warn`，`deliveryGate` 只要求 `findings` 非空 | **已修**：改述为默认 warn，阻断由 `law_verify` block 级策略、人设纪律 3 与 `patent-fact-check` 承担 |
| S10-006 | 同文 `:10`；`docs/patent-workbench-plan.md:85`；`docs/patent-workbench-tasks.md:184` | P2 | 传播 `fetch: false`、13 技能、9 模板三项过期事实 | 设计稿 `:10` 已随本轮修正（`fetch` 2026-10-12 反转、16 技能、13 模板）；另两份文档登记 |
| S10-003 | `snapshots/session/patent-{infringement,invalidation,reexamination}/snapshot.yml` | P2 | 3 组 recap 快照输入只给 manifest 阶段子集（6/8、9/14、9/14），把 `完成状态: incomplete` 与降级阶段钉成期望；prompt 还要求审批门写「已人工确认」，与「recap 不执行阶段」相反 | 登记（需 key 重录） |
| S10-004 | `snapshots/session/patent-*-chain/snapshot.yml` | P2 | 3 组 chain 钉的是 `approveStageGates` 关闭时的审批契约（教模型传 `approveStageIds`），而 shipped preset 直接拒绝该参数；第二次运行实为整链重跑 | 登记 |
| S10-005 | `snapshots/session/patent-writing-patterns/cordis.yml` | P2 | 快照组合未带 `sectionCategories`，pin 下 8 类 24 条，而 preset 只注入 5 类 | 登记 |
| S10-007/008 | `docs/patent-mode-design.md:252,396,451,468`；`ADR-002:19,30` | P2 | 知识基线仍写成用户级文件；ADR-002 的装配器决定未接线且 Consequences 自相矛盾 | 登记 |
| S10-009…013 | 设计稿 §2.1/§4、`plan.md`、`ADR-002:42`、preset 注释 | P3 | 草案清单不可作挂载规范、退役工具名 `ask_user`、母计划计数过期、ADR 禁止项与 `workflow-runs` 回落并存、preset 注释残留「无效反方」 | 登记 |

**P0 覆盖结论**：按台账 15 条 P0（非派单所述 11 条）核对，这 7 组快照**直接覆盖 0 条**——它们钉的是 `patent_workflow(_run)`、`parse_office_action` 与 writing-patterns 段，而 15 条 P0 落在 atoms、规则资产、路径守卫、附图验证、PDIR 与面板检查。W7 的回归策略不得把这 7 组计入 P0 回归证据。

负向发现：`patent-workbench-tasks.md` 三处计数与磁盘一致；§12.3 防线 5/7 与 preset、plantask 逐条对应；ADR-001 双语与 i18n 一致且与 `workbenchCaseRoot` 实现一致；ADR-002 的写入根与失败语义已落地；`render_patent_document` 13 模板与磁盘一致。

### S6 `patent-workflow` 测试 B（26 文件 / 3,629 行）

结论 CONDITIONAL：0 P0 / 0 P1。26 文件 195 用例、616 断言、47 条 `toThrow`、22 条 `rejects`、仅 3 条 `not.toThrow`；零模块 mock/spy/fake timer，5 个临时目录全部清理，4 轮 shuffle 全绿——是真实防线而非「只断不抛错」。

| ID | 位置 | 级别 | 症状 |
|---|---|---|---|
| S6-01 | `tests/workflow/executor.spec.ts:251-256` | P2 | 空输出/缺 handler 路径把 `retries` 记成「尝试数」（maxRetries=2 时报 3）并钉死；成功路径同一字段表示「重试数」。**W7 必须先由 S4 定语义再改测试**，否则修一处红一处 |
| S6-03 | `tests/artifacts-store.spec.ts:267-299` | P2 | 索引损坏只测读侧；损坏后下一次 `putArtifact` 会把索引整体覆盖为 1 条，旧条目永久消失且无告警 |
| S6-04 | `src/worker-contract.ts:6,21-31` | P2 | 模块头声称输入契约被校验，实际 `contentSchema`/`qualityGate`/`optional` 零读取零测试 |
| S6-05 | `tests/worker-contract.spec.ts:171-203` | P2 | 检索完备性门禁是整篇子串匹配，「命名族清单：本轮未做」即可通过；无对抗用例 |
| S6-06 | `tests/workflow/signal.spec.ts:16-19` | P2 | 回退信号句界不认换行、不处理后置否定，且与 `rule/text-utils.ts:45` 的边界集合不一致；无用例 |
| S6-02/07/08/09/10/11/12/13/14/15/16 | `collect.ts:166`、`workflow-degradation.spec.ts:272`、`role-contracts.spec.ts:33`、`plan-signal.spec.ts:23`、三处不可达输入用例、`artifacts-store.spec.ts:237`、`flexible-plan-store`、`assemble-disclosure`、`workflow.ts:337`、`loader-composition.spec.ts:66`、`artifacts-store.spec.ts:100` | P3 | 收口策略优先级与 JSDoc 相反、并行组取消用例无法区分并行与串行、`forbiddenActions` 只断类型、覆盖表用长度代替键集、读取次数耦合、`instanceof Error` 弱断言、坏计划 JSON 抛裸 `SyntaxError`、只有测试消费者的包装、取消两种错误类型、组合测试不过配置面、POSIX `mode` 断言 |

负向发现：`workflow-degradation` 的降级/取消语义逐项钉住（调用次数、`retries`、诊断键不落共享 state、同 `AbortSignal` 实例）；`artifacts-store` 覆盖 12/64 位 ref、篡改、17 变体索引、并发串行化与锁失败恢复；`replay-consistency` 是真 JSON 往返 + digest 重算；`keywords-determinism` 是并行度不改变 prompt 的逐字回归；`model-call-log` 覆盖并发编号与三种截断；`docket-issue` 读随包资产而非 fixture 自证。

跨槽提示：`previous_claim_strategy` 等 5 个注入键在三个包内无读者，注入面只有 `previous_claims`/`claims` 被消费（S6-02 因此只能记 P3，建议 S4/S9 复核注入面是否收窄）。

### S12 快照 A：OA 响应与期限（20 文件 / 7,495 行）

结论 FAIL（1 条 P0 已修）：「11 个专利场景全绿」在本槽开始时不成立——4 个 recap 场景因 S4-01 的 `__recap` 改名而红，且 `workspace.expected` 不会被 refresh 重写，必须改名文件名。

| ID | 位置 | 级别 | 症状 | 状态 |
|---|---|---|---|---|
| S12-01 | `snapshots/session/patent-{oa-response,infringement,invalidation,reexamination}/` | **P0** | recap 记录名改为 `<base>__recap` 后，4 个场景的 `持久化:` 行与 8 个期望工作区文件仍是旧名；快照车道 7 过 4 红，且 refresh 无法单独修好（工作区比较仍红） | **已修**：4 个 fixture 各重录 1 行；8 个期望文件 `git mv` 为 `__recap.*`（内容逐字不变）；11/11 场景与 corpus 门通过 |
| S12-02 | `snapshots/session/patent-oa-chain/` | P1 | 「暂停记录不被 recap 覆盖」这条已修行为在语料里没有落点：唯一覆盖审批门的场景不传 `caseId`，第二次调用本就是整次重跑 | 登记 |
| S12-03 | `snapshots/session/patent-oa-chain/cordis.yml` | P1 | 审批门只钉住「开关关闭」一侧；出厂 preset `approveStageGates: true` 下 `approveStageIds` 会被拒，「服务放行/拒绝/取消」与「检查点续跑」零覆盖 | 登记 |
| S12-04 | `snapshots/session/patent-oa-response/session.v4.jsonl:22` | P1 | recap 由模型自报「已人工确认」把审批门判完成，被钉成期望；产品裁决（S4-04）落地时本场景必须同批重录 | 登记 |
| S12-05/07/08/11 | `patent-deadline/cordis.yml`、`patent-claim-chart`、`patent-oa-response`、`patent-oa-chain` | P2 | `patent_deadlines` 全语料零调用（工具结果面零覆盖，排除理由成立）；`claim_chart_build` 只钉 not-covered/high 一种分支且不传 `case_id`；`caseId` 落点只钉住「未配置工作根」形态；`response_check`/`legal_gaps` 只钉失败分支 | 登记 |
| S12-06/09/10 | `patent-deadline/cordis.yml:2`、v3 代际、`snapshot.yml` 双写 | P3 | 注释高估日历钉住强度；`snapshots/session` 的 v3 代际不被重放（惰性）；`input.task` 与 JSONL 双写且无一致性断言 | 登记 |

**规模修正**：`patent-oa-response` 的 6,446 行不是单条巨型会话——会话本体 37 个事件（60 KB），5,989 行（92.9%）是 `patent-jobs` 组合共用的 `tool-schemas.expected.json`（71 个工具），无跨文件重复。

**W5 修复面钉住情况**：panels 渲染复核、PDIR、PDF、外观设计四条在语料里零调用；`caseId` 只钉住未配置工作根的落点；`response_plan_entries` 已在正确时点重录。**这 4 组不得计入 W5/W6 的 P0 回归证据。**
