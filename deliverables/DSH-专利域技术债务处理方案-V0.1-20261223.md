# 专利域技术债务处理方案（V0.1，2026-12-23）

依据：2026-12-23 专利域全量技术债务扫描（Brooks-Lint 技术债务评估，健康分 20/100）。
扫描范围：`packages/patent/*` 22 个包 + `packages/client/ui-patent-*` 4 个包（源码约 24.5 万行、测试约 25 万行）。

## 处理原则

- 逐条登记、按批合并实施；同一 PR 内只做同一主题，尽量不跨主题扩大评审面。
- 用 5 个 PR 覆盖 17 条债务（另 1 条走决策），按“先安全边界、后结构/重复”的顺序串行合并，避免同文件冲突。
- 每条债务在 issue 中以 ID（D01–D17）可追溯；每个批次一个 PR，一个 PR 对应一个子 issue 与验收命令。
- 已知限制（25 个包 README 的 Known Limitations）保持为有意债务，只录入台账，不强行偿还。

## 债务清单与批次

| ID | 债务 | 级别 | 证据 | PR 批次 |
|---|---|---|---|---|
| D01 | 策略包硬编码工具名（FILE_TOOLS/NETWORK_TOOLS/INTERACTIVE_TOOLS）与工具注册表、团队白名单重复 | 严重 P9 | patent-case-policy/src/index.ts:63-65；patent-teams/src/members.ts:88-90；patent-tools/src/wiring.ts:520/626/766/1098 | PR-1 |
| D02 | `patent-core` “纯库”契约与实现不符（cordis、node:fs、跨域依赖） | 警告 P6 | README:12；src/index.ts:2；session-cwd.ts:13；figure/verification.ts:286；6 个 fs 文件；docs/subsystems/patent.md:1311 | PR-2 |
| D03 | 策略/规则门越界依赖基础设施与多个流程包 | 警告 P4 | patent-case-policy/src/index.ts:11-16；patent-rule/package.json 依赖 15 | PR-1 |
| D04 | 法域反向依赖专利域（legal-law → patent-index-asset） | 建议 P2 | legal-law/src/types.ts:8；baseline.ts:29 | PR-1 |
| D05 | 客户端经 `./src/*` 直连宿主源码 | 建议 P2 | ui-patent-teams/src/client/teams-model.ts:19 | PR-1 |
| D06 | 工作台 legacy/managed 双栈并存（约 3,600 行） | 警告 P4 | case-reader.ts:993；revision-writer ~600；managed-* ~2,016；managed-case-source.ts:42；rpc.ts:147 默认 legacy | PR-3 |
| D07 | 三套存储模式词汇与隐式混合态 | 警告 P6 | rpc.ts:79/147；workspace-mode.ts:15；case-policy/index.ts:789-800 | PR-3 |
| D08 | 写作读模型绕过案件投影（双读模型） | 警告 P4 | patent-writing/src/case-model.ts:196-243 | PR-3 |
| D09 | 图面几何包围盒服务端/客户端重复 | 警告 P4 | figure-issues.ts:398-483；ui-patent-workbench/workbench-model.ts:734-773 | PR-3 |
| D10 | 五套并发互斥实现 | 警告 P6 | case-lock.ts:22；team-lock.ts:43；revision-writer.ts:84；writing service.ts:240；case-policy/index.ts:846 | PR-3 |
| D11 | 重复基线 225/235 为专利域、13 对跨域、门禁忽略测试 | 警告 P6 | scripts/duplication-baseline.json；.jscpd.json:7；30-token 复扫 405 克隆 / 1.21% | PR-4 |
| D12 | 规则三载体并存且 RuleLoader 文件级失败静默跳过 | 警告 P4 | compliance.yaml（patent-compliance.ts:32）；RuleLoader.ts:727 | PR-4 |
| D13 | 巨型测试文件/夹具与质量门基线（as unknown 81 处、typed-errors 116 文件、nested-ternary 90 文件） | 警告 P2 | patent-workflow-run.spec.ts 3,110 行；managed-case-reader.spec.ts 3,008 行；fixtures 1.0MB / 19,987 行 | PR-4 |
| D14 | 超长函数与巨型文件、`patent-tools` 聚合包与 `wiring.ts` 总入口 | 警告 P6 | 131 个 ≥100 行函数、22 个 ≥150；wiring.ts:766 327 行；wiring.ts 1,230 行/102 import；patent-tools 97,369 行 | PR-5 |
| D15 | 公开接口 11 处 @deprecated 遗留字段 | 建议 P2 | figure-input.ts:279-300；figure-submission.ts:70-90；structure-types.ts:360,367；version.ts:9 | PR-5 |
| D16 | 文档漂移与限制声明门禁只查结构 | 建议 P2 | patent-writing/README.md:113；.agents/notes/proposed/...2026-08-26-hygiene-gate-debt-and-conflict.md:42-46；vitest.config.ts:359-364 | PR-5 |
| D17 | `adversary-review` 无模型确定性骨架需决策（落地 LLM 或冻结为设计边界） | 警告 P4 | adversary-review.ts:15,155；历史 TD-PAT-013 记为“冻结”，但与当前 TODO/阶段语义不一致 | 决策（不直接进 PR） |

## PR 批次与顺序

| 批次 | 主题 | 包含债务 | 依赖 | 主要验证 |
|---|---|---|---|---|
| PR-1 | 策略与边界收紧 | D01、D03、D04、D05 | 无 | `pnpm run typecheck`、相关包测试、`verify-no-unknown-casts` |
| PR-2 | `patent-core` 纯库契约拆分 | D02 | PR-1（依赖文件已稳定） | `pnpm run test` 相关包、`pnpm run typecheck`、`verify-package-dependencies` |
| PR-3 | 存储模式、读模型与锁收敛 | D06、D07、D08、D09、D10 | PR-2 | `patent-workbench`/`patent-writing`/`patent-case` 测试、桌面/web 相关测试 |
| PR-4 | 重复、规则与测试门禁治理 | D11、D12、D13 | PR-3（避免基线文件冲突） | `pnpm run duplication`、`pnpm run test:coverage`（专利包）、规则加载测试 |
| PR-5 | 复杂度、弃用与文档清理 | D14、D15、D16 | 无（可与 PR-4 并行，但避免同文件同改） | `pnpm run lint`、`pnpm run typecheck`、`pnpm run test:docs` |
| 决策 | `adversary-review` 能力边界 | D17 | 无 | 在跟踪 issue 中记录结论后关闭 |

## 跟踪方式

- 已开 1 个总跟踪 issue（#1274）+ 5 个批次子 issue（#1269–#1273），Task 类型，标签 `area/patent` + `kind/techdebt` 及各自领域标签。
- 每个批次合并后，在总跟踪 issue 的清单中勾掉对应债务与 PR，并关闭对应子 issue。
- D17 走决策记录，结论写入对应子 issue 或其替代 issue，不阻塞 5 个 PR。
- 全量扫描复测门禁：一轮全部合入后重跑扫描（`duplication`、`test:coverage`、`typecheck`、`lint`、插件包相关门禁），对比健康分与基线。
