# 专利域质量审阅 · W1 基线报告

- 日期：2026-12-08
- 分支：`audit/patent-quality`
- 计划：`reports/patent-quality-plan.md`（v2.1）

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始 HEAD | `4eb80188ce`（master） |
| 起始工作树 | 不干净：5 个已暂存的专利域改动 + 未跟踪的审计笔记/计划 |
| 处理 | 按用户指示先提交：`d1d6d30`（PatSnap PDF 兜底文档）、`4759f2a`（归档计划笔记）、`754271f`（本计划），随后建分支 |
| 审计基线 HEAD | `acd42b7`（另含 `verify-repository-references` 修复） |
| 遗留未跟踪 | `.design/`（本地设计草稿，未纳入审计基线） |

## 2. 命令结果

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm run typecheck` | ✔ 通过 | exit 0 |
| `pnpm run lint` | ✔ 通过 | exit 0 |
| `pnpm run duplication` | ✔ 通过 | 0 克隆（tsx 546 文件 / typescript 4160 文件，982,882 行） |
| 专利域测试 `vitest run packages/patent` | ✔ 通过 | exit 0 |
| `pnpm run test:coverage` | ✘ **失败** | 5 个测试文件 / 6 个用例失败（共 4108 文件、83,207 用例） |
| `pnpm run build` | ✔ 通过 | exit 0 |
| `pnpm run doc-sync` | ✘ **失败** | 53 个门中 47 通过、6 失败 |
| 14 条专利校验脚本 | ✔ **全部通过** | core-exports、figure-renderers、team-roster、team-stages、document-output、oas-gold、law-coverage、law-freshness、rule-alignment、rule-citations、authority-metrics、plan-shadow-report、rehearse-amendment、authority-closeout |

## 3. 失败项与归属

### 3.1 覆盖率门禁（域外，既有）

失败用例均不在专利域（专利域测试全过）：

- `scripts/verify-suppression-reasons.spec.ts`（2 个）
- `apps/desktop/tests/operation-journal.spec.ts`（1 个）
- `scripts/report-structure.spec.ts`（1 个）
- `scripts/gen-client-catalog.spec.ts`（1 个）
- `scripts/persistence-schema.spec.ts`（1 个）

**归属**：非专利域，非本计划引入。**影响**：`test:coverage` 不能直接作为专利域覆盖率信号；专利域覆盖率需以 `vitest run --coverage packages/patent` 的分片结果单独判定。**建议**：作为 P1 跨包线索记录，交回对应 owner，不在本计划内修复。

### 3.2 doc-sync（6 个失败门）

| 门 | 失败原因 | 归属 |
|---|---|---|
| group README packages | `packages/core/README.md` 缺 `session-data/` 行（基线 commit 上同样缺） | 既有，非专利域 |
| skill plugin package list | `packages/preset/agent-preset/skills/dsh-doc/references/packages.md` 过期 | 既有 |
| persistence type history | `event:agent/inbox/spliced` 的持久化历史分叉 | 既有 |
| persistence catalog | `docs/persistence-catalog.*` 与 schema 过期 | 既有 |
| repository references | 已提交的计划笔记含裸 commit hash | **本次提交引入 → 已修复（`acd42b7`），门现为 ✔** |
| doc graphs | `gen-doc-graphs` 堆内存耗尽（exit 134） | 环境性（4 GB 堆上限） |

## 4. 基线结论

- 专利域自身的信号是干净的：测试、构建、类型、lint、重复检测、14 条专利门禁全部通过。
- 仓库级两道门（覆盖率、doc-sync）当前为红，原因均在专利域之外或为环境限制；审阅期间引用它们时必须注明归属。
- 结构债务不在静态信号里（`any`/`@ts-ignore`/空 catch/循环依赖均为 0），因此 W2 起以深审为主，不以静态扫描代替。

## 5. 吞吐校准

5 路校准审阅（index-asset / methodology / writing-patterns / patent-fees / tool-literature）已完成：

| 槽 | 审阅行数 | 耗时 | 发现数 | 抽样复核 |
|---|---:|---|---:|---|
| S1 patent-index-asset | 893 | 待记 | 10（P2 1 / P3 9） | 2/2 成立 |
| S2 methodology | 1,574 | 待记 | 23（P2 11 / P3 12） | 4/4 成立 |
| S3 writing-patterns | 3,008 | 待记 | 20（P2 4 / P3 16） | 4/4 成立 |
| S4 patent-fees | 4,630 | 待记 | 22（P2 7 / P3 15） | 3/3 成立 |
| S5 tool-literature | 5,717 | 待记 | 29（P1 1 / P2 11 / P3 17） | 5/5 成立 |

**合计**：15,822 行，104 条发现（P0 0 / P1 4 / P2 31 / P3 69，按统一口径重打分后），抽样复核 18/18 成立。

**口径问题**：5 路各自定义了严重度口径，结论可靠但分级不可比。已按计划第 3 节统一重打分，例外见 `reports/patent-quality-debt-register.md` 的口径说明。

**吞吐实测**：5 路并行约 25 分钟墙钟完成 15.8k 行的完整通读 + 证据核查，即每路约 6k–20k 行/小时（小包、低复杂度样本）。据此：

- 原始阅读速度不是瓶颈；瓶颈是主 agent 的分诊、抽样复核与 P0 验证。
- **锁定工期：目标 6 周（30 个工作日），承诺上限 7 周。** 复杂大文件（如 1,453 行的 `patent-workflow-run.ts`）的审阅速率会显著低于校准样本，因此不采用更乐观的 5 周；剩余缓冲用于加深审阅与吸收 P0 修复波动。
