# 专利域全量质量审阅 / 精简 / 技术债计划（v2.1）

- 状态：已就绪，待执行
- 日期：2026-12-08
- 修订：2026-12-08 按独立评审修正基线数字、门禁归属与分级口径
- 执行分支：`audit/patent-quality`（基线 commit 待 W1 记录）
- 并行度：5 个子 agent
- 范围：专利域全部代码与资产（含 tests、脚本、preset、文档、快照）

## 1. 目标

1. 对专利域全部代码做深度质量审阅。
2. 识别技术债务并分级（P0–P3）。
3. **P0 识别后当天修复并验证**；P1–P3 只登记。
4. 计划执行完毕后汇总台账，重新划定执行顺序（Wave 1/2/3）。

## 2. 范围基线（实测）

| 区域 | 规模 |
|---|---|
| `packages/patent/` 16 个 workspace 包 | src 155,918 行 / 668 文件；tests 158,819 行 |
| `scripts/*patent*.ts` | 39 个文件（17 spec + 22 实现），13,888 行 |
| 根 `package.json` 专利脚本 | 16 条 |
| `scripts/run-gates.ts` 专利门禁 | 10 条 |
| CI（`ci-fork.yml`）专利门禁 | 5 条显式运行；10 条全部经 CI 覆盖（另 5 条经 `hygiene`/`test:docs` 间接触发） |
| preset / 技能 | `packages/bundle/web-app/presets/patent.md` 88 行、`patent.zh.md` 88 行、`patent.patch.yml` 757 行；`packages/bundle/web-app/skills/patent/` 16 个技能目录 |
| Web 测试 | `apps/web/tests/patent-teams-panel.e2e.ts` 93 行；bundle preset 测试 893 + 116 行 |
| 文档 | 7 个 md，2,373 行 |
| 快照 | `snapshots/session/patent-*` 11 个目录、51 个文件、约 2.2 MB |
| 评测基线 | `packages/self-evolve/evaluation/patent-oas-*.json` 3 个 |
| 资产 | 各包 `assets/`（规则 YAML、模板、locales）、技能 Markdown，未计入行数统计 |

规模集中度：`patent-tools` 45% + `patent-core` 25% = 全域 src 的 71%。

### 包依赖要点

- DAG，无循环依赖。
- `patent-core`：约 10–11 条入边（按是否计入 `devDependencies` 复算，万能依赖，高扇入）。
- `patent-tools`：约 8–9 条出边（同上口径，万能消费者）。
- 无入边：`patent-teams`、`writing-patterns`、`patent-fees`、`tool-literature`。

## 3. 分级标准（P0–P3）

用 **影响(1–5) × 可能性(1–5)** 打分。

| 级别 | 判据 | 本期动作 |
|---|---|---|
| **P0** | 分数 ≥ 16，或命中任一硬条件：① 法律文书/规则结论错误或静默错误；② 数据丢失/损坏、资源或进程泄漏；③ 安全边界（路径穿越、命令注入、凭据泄漏）；④ 门禁失效或恒真（假通过）；⑤ flaky 测试使门禁不可信；⑥ 正常路径崩溃/未捕获异常；⑦ 违反仓库硬规则（新增的未命名空 catch、超出 `no-unknown-casts.baseline.json` 基准的新增 `as unknown`、未声明的持久化类型变更） | 当天识别。软件类（③④⑤⑥⑦）当天修复，单项时间盒 ≤ 1.5h，超时降级 P1 并记录；法律/数据类（①②）当天须完成定位+隔离+记录，修复可跨天但须复核升级 |
| **P1** | 分数 10–15：重复实现导致分叉风险、抽象泄漏、高改动成本的设计债 | 只登记，W7 重排 |
| **P2** | 分数 5–9：可维护性、可读性、测试质量 | 只登记 |
| **P3** | 分数 ≤ 4：命名、注释、格式、文档漂移 | 只登记 |

## 4. 深度审阅 rubric（每个文件必须回答）

结论必须带 `file:line` 证据。

### 4.1 生产源码（`src/**/*.ts`）

1. 职责边界：是否只承担一个变化原因？>500 行、>10 个导出即标记。
2. 每个导出：是否有当前消费者？前置/后置/不变量是否写全？
3. 错误处理：typed failure？空 catch 是否命名？是否吞错或静默降级？
4. 资源生命周期：subprocess / 端口 / timer / abort / dispose 是否有唯一 owner？
5. 并发与状态：竞态、共享可变状态、模块级单例、隐式全局。
6. 类型安全：`any`、`as unknown`、`@ts-ignore`、非空断言。
7. 重复：与哪个文件重复？哪一份是权威？
8. 安全：路径拼接、命令执行、凭据、外部输入校验。
9. 测试对应：行为是否被真正覆盖（不是行覆盖）。
10. 文档：JSDoc / README 是否与实现一致。

### 4.2 测试（`tests/**/*.ts`）

- 测行为还是测实现；断言强度；过度 mock；重复 fixture；flaky 风险（时间、端口、共享状态、并发）；覆盖错觉。

### 4.3 门禁脚本（`scripts/verify-patent-*.ts`）

- 是否恒真或可轻易绕过；是否覆盖声称的全集；失败信息是否可行动；是否真的进了 CI。

### 4.4 资产与文档

- 规则 YAML：条款编号、来源、有效期是否可追溯。
- preset / 技能 Markdown：是否与注册面一致。
- 文档：与实现是否一致（不是当散文审）。
- 快照：不逐行读，用重新生成 + diff 验证。

### 4.5 已确认的静态事实（不要在此重复浪费时间）

`any`=0、`@ts-ignore`/`@ts-expect-error`=0、空 catch=0、无循环依赖、真 TODO 仅 2 处（`patent-core/src/atoms/handlers/builtin/adversary-review.ts:15,155`）。
因此审阅精力优先放在：**架构边界、重复与权威判定、资源生命周期、测试质量、门禁有效性、死导出**。

### 4.6 法律事实核验源（硬条件①的取证依据）

法律文书/规则结论类 P0 不能靠审阅者常识判定，必须落到可追溯的权威来源：

- 法条与程序：以现行《专利法》《专利法实施细则》《专利审查指南》的官方版本为准，记录版本与施行日期。
- 规则 YAML：每条规则须能对应到条款编号 + 来源文件 + 有效期；无来源或来源过期的记为“来源缺失”，按 P1 登记（若结论本身错误则升 P0）。
- 证据形式：给出 `file:line` + 引用的法条/指南条款 + 现行有效版本的出处；无法给出出处的，不判 P0，改为“待核”。
- 裁决：法律正确性结论由主 agent 汇总后交领域评审确认，不由审阅槽单独定级。

## 5. 五槽并行架构

5 个槽位是固定执行位，一次只做一个审阅单元，完成整个单元才切换。

| 槽 | 角色 | 典型任务 |
|---|---|---|
| S1 | 核心引擎 | `patent-core`：ModelPort、atoms、checker、claim-chart、problem、evidence、reasoning、graph、quality |
| S2 | 规则与合规 | `patent-rule`、`patent-law`、规则 YAML 资产、合规门禁 |
| S3 | 工具与集成 | `patent-tools`（按子系统切块，长期占用） |
| S4 | 文书与编排 | `patent-document`、`patent-filing`、`patent-deadline`、`patent-workflow`、`patent-teams` |
| S5 | 数据与外围 | `patent-data`、`patent-knowledge`、小包、`scripts/*patent*`、web / bundle / 文档一致性 |

**权威实现判定顺序**（判定重复簇时统一使用，并写进结论）：

1. 被 CI 直接运行的门禁脚本所调用者；
2. 被 preset / bundle 的 `cordis.patch.yml` 或注册表引用者；
3. 有行为测试覆盖者；
4. 被包入口（`src/index.ts`）导出者；
5. 以上都不满足、仅被深路径导入者。

**单单元切块上限**：每个审阅单元 ≤ 25 个文件或 ≤ 3,000 行（先到者为准）；超出则拆成多个单元分别给 brief，禁止单个 agent 自行截断后声称已审。

槽位规则：

- 只读，不改文件；修复统一由主 agent 或 `fixer` 执行。
- 一个包或子目录同一时间只归属一个槽。
- 依赖顺序：`patent-core` → 其余包；`patent-tools` 内部按 wiring → pdf → figure → tool 的顺序。
- 每周按剩余体量重排，但不得挪走未完成的单元。

**周 × 槽矩阵**（W1 校准后按实测吞吐微调；“—”表示该周已无本槽任务，按剩余体量重排到 S3/S5 的积压或横向交叉复核）：

| 周 | S1 核心 | S2 规则合规 | S3 工具集成 | S4 文书编排 | S5 数据外围 |
|---|---|---|---|---|---|
| W1 | 校准包 | 校准包 | 校准包 | 校准包 | 校准包 |
| W2 | `atoms` | checker / claim-chart / problem / reasoning | evidence / graph / quality / draft | ModelPort / ipc / `index.ts` | core tests |
| W3 | `patent-rule` | `patent-law` | `patent-document` | `patent-filing` / `patent-deadline` | `patent-data` / `patent-knowledge` |
| W4 | — | 规则 YAML 资产 | tools：`wiring` / `index` / `config` / 6 个 PDF 通道 | — | tools：`legal-gaps` / `figure` 前半 |
| W5 | — | — | tools：`figure` 后半 / 22 个 figure 工具 / `tool` 其余 | `patent-workflow` / `patent-teams` | `scripts/*patent*` |
| W6 | — | 合规门禁复核 | — | 16 个技能目录 | web / bundle / 文档 / 快照一致性 |

## 6. 工期

| 情景 | 工期 | 条件 |
|---|---|---|
| 乐观 | 5 周（25 个工作日） | 5 路稳定产出，误报率 < 15% |
| **基准** | **7 周（35 个工作日）** | 6 周审阅 + 1 周收尾 |
| 保守 | 8 周（40 个工作日） | 误报率高、P0 修复反复、需要重审 |

估算模型：

```
聚合吞吐 = 并行审阅者 × 有效工时/天 × 单人深度审阅速率 × (1 − 整合开销)
纯审阅   = 330,000 行 / 约 12,000 行/天 ≈ 27.5 天
+ 基线与校准 2 + P0 修复 6 + 横向精简 3 + 汇总重排 2 + 缓冲 4 ≈ 45 天 → 8 周含缓冲
取 7 周为基准（W1 校准后锁定）；上列 45 天含 W1 校准审阅与 4 天缓冲，对应 8 周保守情形。
```

瓶颈是主 agent 的分诊、去重、复核与验证，不是审阅速度；5 路相比 3 路约省 1–2 周，而非线性减半。

## 7. 七周计划

| 周 | 审阅量（约） | 主要内容 | 退出标准 |
|---|---:|---|---|
| **W1** | ~45k | 基线 + 校准包：`patent-index-asset`、`methodology`、`writing-patterns`、`patent-fees`、`tool-literature`、`patent-law` | 基线报告；实测吞吐；工期锁定；小包 100% 深审 |
| **W2** | ~69k | `patent-core` 全量（196 src / 131 tests） | core 文件分诊 100%；P0 列表产出；33 个疑似死导出确认 |
| **W3** | ~53k | `patent-rule`、`patent-document`、`patent-filing`、`patent-deadline`、`patent-data`、`patent-knowledge` | 6 包 100% 深审 |
| **W4** | ~70k | `patent-tools` 前半：`wiring.ts`(920)、`index.ts`、`config.ts`、6 个 PDF 通道、`atoms/legal-gaps.ts`(820)、`figure/` 前半 | tools 分诊 100%；PDF 通道权威判定 |
| **W5** | ~72k | `patent-tools` 后半：`figure/` 后半（122 文件、35k）、22 个 figure 工具、`tool/` 其余（`patent-workflow-run.ts` 1,453 为首） | `patent-tools` 100% 深审 |
| **W6** | ~45k | `patent-workflow`、`patent-teams`、`scripts/*patent*`、web/bundle preset、16 个技能目录、文档与快照一致性 | 全仓专利域文件覆盖率 100% |
| **W7** | 收尾 | P0 清零、横向精简、台账去重重排 Wave 1/2/3、全量复跑、最终报告 | 所有 P0 关闭或记录未修原因；全量验证通过 |

### 各周补充任务

**W1**
- 记录基线 commit，建分支。
- 跑全部基线命令并归档输出。
- 用同一批小包让 5 个槽各审一部分，统一 rubric 口径。
- 固化死导出/未引用导出的检测命令，清单落盘为 `reports/patent-quality-dead-exports.json`；后续 33 / 340 等计数以该文件为准。
- 写入 `reports/patent-quality-baseline.md`。

**W2**
- 模块分槽：S1 = `atoms`（11k）；S2 = checker / claim-chart / problem / reasoning；S3 = evidence / graph / quality / draft；S4 = ModelPort / ipc / `index.ts`(825)；S5 = tests（131 文件）。
- 逐个确认 33 个疑似未引用导出（以 W1 落盘的 `reports/patent-quality-dead-exports.json` 为准；`exports` 含 `./src/*`，深路径导入可能仍在用）。
- core 扇入约 10–11，任何 P0 修复后跑全专利域聚焦测试（`pnpm test -- packages/patent`）。

**W4 / W5**
- PDF 通道 6 个文件：先判定权威实现，再登记其余为重复或回退。
- `figure/` 子系统（122 文件、35,213 行）独立设退出标准，避免淹没在 tool 层。
- 12+ 个 >1,000 行的 spec 随包审。

**W6**
- 脚本三分组：门禁 12 / 评测 8 / 运行 2。
- 必读三大文件：`patent-oas-gate-core.ts`(2,239)、`patent-oas-run-core.ts`(1,162)、`verify-patent-rule-alignment.ts`(884)。
- 必查：10 条专利门禁**已全部进 CI**——5 条由 `ci-fork.yml` 显式运行，2 条（`patent-core-exports`、`patent-figure-renderers`）经 `pnpm run hygiene`，3 条（`patent-team-roster`、`patent-team-stages`、`patent-document-output`）经 `test:docs`/`doc-quick` 的 `quick` 过滤。核查重点是这些间接路径是否因 `quick` 过滤或聚合短路而失效，而非“未进 CI”。

**W7**
- 约 340 个疑似死导出（以 W1 落盘的 `reports/patent-quality-dead-exports.json` 为准）：逐个确认消费者后才进入删除提案；只提案，不盲删。
- 用 `pnpm run duplication` 的 AST 克隆检测交叉验证人工发现的重复簇。
- 快照用重新生成 + diff 验证。

## 8. 每日节奏

```
09:00  下发 5 份 brief（目标/文件/非目标/验收/返回格式）
09:15  5 路并行审阅
12:00  第一轮回收：分诊、去重、抽样复核
13:30  第二轮下发（修正 brief 或续做同一单元）
16:30  第二轮回收 + 当日 P0 修复窗口（1.5h）
17:30  更新台账、当日小结、提交
```

主 agent 每天约 2 小时用于分诊与复核，不随槽位增加而缩短。

## 9. P0 修复机制

- 判据见第 3 节。
- 滚动修复：每天 16:30–17:30。
- 时间盒分档：软件类（硬条件③④⑤⑥⑦）单项 ≤ 1.5h，超时降级 P1 并记录原因；法律/数据类（硬条件①②）当天完成定位、隔离与记录，修复可跨天但须经主 agent 复核并升级跟踪。
- 并行修复：≥3 项完全不相交且机械同构时派 `fixer`，否则主 agent 串行。
- 每项最小交付：根因 → 修复 → 回归测试 → 相关快照/门禁 → 独立提交。
- P1–P3 只登记。

## 10. 质量控制（防止“假深度”）

1. 证据强制：每条发现含 `file:line`、症状、影响、建议。
2. 抽样复核：每日抽 20% 结论；某槽误报率 > 20% 时该槽当周结论全部重审。
3. 结论去重库：槽位先查后报。
4. 覆盖率对账：每周核对「已审文件数 = 范围内文件总数」。
5. 口径校准：W1 用同一批小包比较 5 槽结论。
6. P0 双向验证：必须有可复现证据，否则降级。

## 11. 风险与对策

| 风险 | 对策 |
|---|---|
| 分支漂移（6 个月 871 次提交） | 固定基线 commit；每天 rebase 并复跑基线 |
| 静态信号干净 → 误判无债 | rubric 要求必须审结构、重复、测试 |
| 5 路结论口径不一 | W1 校准 + 统一模板 + 主 agent 复核 |
| 主 agent 成为瓶颈 | 每天固定 2h 分诊；槽位整单元切换 |
| 误报淹没台账 | 抽样复核 + 误报率阈值 + 去重库 |
| 死导出误删 | 只提案；逐个确认消费者 |
| 修复引入回归 | 只修 P0；小步提交；每步跑聚焦测试 + 快照 |
| 覆盖率门禁与精简冲突 | 删代码同步删测试并保持 per-file 100%；模型可见文本变更更新快照 |
| 持久化/会话格式变更 | 遵循 `SESSION_FORMAT_VERSION` 与 persistence-change 文档规则 |

## 12. 台账模板

```
ID | Package | File:Line | Category | Symptom | Evidence | Impact | Severity
   | Proposed fix | Effort(S/M/L) | Status(open/fixed/deferred) | Wave
```

Category：正确性 / 生命周期 / 错误处理 / 并发 / 重复 / 死代码 / 抽象 / 测试质量 / 文档漂移 / 性能 / 安全。

## 13. 交付物

1. `reports/patent-quality-baseline.md`（含实测吞吐与工期锁定）
2. `reports/patent-quality-debt-register.md`（P0–P3，滚动）
3. 每个包的审阅记录（文件清单 + 结论 + 证据）
4. P0 修复提交
5. `reports/patent-quality-review-<date>.md`（最终报告 + Wave 重排）

## 14. 基线命令

```sh
git rev-parse HEAD
pnpm install
pnpm run typecheck
pnpm run lint
pnpm run duplication
pnpm run test:coverage
pnpm run build:artifacts && pnpm run build:check
pnpm test -- packages/patent
pnpm run doc-sync
pnpm run verify-patent-core-exports
pnpm run verify-patent-figure-renderers
pnpm run verify-patent-rule-alignment
pnpm run verify-patent-law-coverage
pnpm run verify-patent-law-freshness
pnpm run verify-patent-rule-citations
pnpm run verify-patent-team-roster
pnpm run verify-patent-team-stages
pnpm run verify-patent-document-output
pnpm run verify-patent-oas-gold
pnpm run gate:patent-oas
```

## 15. 边界说明

- 审阅面 = 668 个 src 文件 + 159k 行测试 + 39 个脚本 + 资产（YAML/模板/locales/技能 MD）+ preset/fixtures + 7 份专利文档 + 11 组快照。
- 快照不逐行读：重新生成 + diff。
- `vendor/nuo-patent` 只记录为 vendored 产物，不审实现。
- `patent-workspace/` 下的业务数据不属于代码范围。
