# W4-7 回源与修复记录（技能、文档、快照、持久化）

- 日期：2026-12-16（2026-12-18 更新 S9-10、S10-004 闭合状态）
- 基线：`origin/master`（#1208）

## 已闭合（10 条）

- `S9-03`：`patent-quality-gate` 技能明确 `completed: true` 不代表 `spec_check`/`enablement_report`/`claim_breadth` 等实体阶段通过，必须逐项核对阶段结果或 `draft_quality`。
- `S9-09`：`packages/bundle/web-app/tests/patent-preset.spec.ts` 新增对 `approveStageGates`、`coverageThreshold`、`structureFigureEnabled`、`figureFontMm`、`figureMinFontMm`、`qualityGate` 六个配置键的断言。
- `S10-003`：回源确认 `patent-invalidation`、`patent-reexamination` 的 `session.v4.jsonl` 已按取消 recap 工具后重录，不再包含旧 recap 提示与「已人工确认」要求。
- `S10-004`：2026-12-18 闭合（#1224，PR #1236）：四个 `patent-*-chain` 快照（`patent-infringement-chain`、`patent-invalidation-chain`、`patent-oa-chain`、`patent-reexamination-chain`）均改为 `composition: patent-oa-approval`，按 shipped preset 审批门语义重录（`approveStageGates: true` 下首调在审批门按拒绝暂停，二次传 `approveStageIds` 被拒），不再钉旧契约。
- `S10-005`：`snapshots/session/patent-writing-patterns/{cordis.yml,cordis.snapshot.yml}` 补齐与 preset 一致的 5 个 `sectionCategories`，并以 keyless refresh 刷新 `system-prompt.expected.md`（从 24 条索引降到 5 类）。
- `S10-006`：`docs/patent-workbench-plan.md` 与 `docs/patent-workbench-tasks.md` 更新 `tool-web fetch: true`、16 技能、13 模板等现行事实。
- `S10-007`：`docs/patent-mode-design.md` 的知识基线改为随包 `@deepseek-ai/dsh-patent-law` 索引与 `law_verify`，用户级基线降为参考。
- `S10-008`：ADR-002 英文/中文版增加 2026-12-15 实现更新，说明确定性装配器条款已被取代并修正 Consequences/遗留风险；配对哈希已重录。
- `G-W6-GAP-S11`：`docs/persistence-changes/2026-10-22-patent-workflow-revisions{.md,.zh.md}` 的 Verification 补齐 `revision-log.ts` 写入方说明，配对哈希已重录。
- `S9-10`：2026-12-18 闭合：`node-web-snapshots` 在 `pnpm run test:web:built snapshot` 之后新增 `pnpm run test:web:built patent-teams-panel` 步骤（`DSH_SNAPSHOT=replay`），让 `apps/web/tests/patent-teams-panel.e2e.ts` 在 PR 上执行 3 个用例；`scripts/ci-workflow.spec.ts` 钉住该步骤。

## 仍开放（4 条，需要模型 key 重录）

- `S12-05`、`S12-07`、`S12-08`、`S12-11`：`patent_deadlines` 零调用、`claim_chart_build` 分支单一、`caseId` 落点单一、`response_check`/`legal_gaps` 只有失败分支；补齐需要新增模型录制场景。

## 验证

- `pnpm exec vitest run packages/bundle/web-app/tests/patent-preset.spec.ts` → 38 用例通过。
- `DSH_SNAPSHOT=refresh ... -t patent-writing-patterns` → 刷新通过；`system-prompt.expected.md` 索引由 8 类 24 条变为 5 类。
- `verify-translation-pairing --write` 更新修改过的双语文档。
- 2026-12-18：`DSH_SNAPSHOT=replay pnpm run test:web:built patent-teams-panel` → `Test Files 1 passed (1)`、`Tests 3 passed (3)`；`pnpm exec vitest run scripts/ci-workflow.spec.ts` 全通过。
