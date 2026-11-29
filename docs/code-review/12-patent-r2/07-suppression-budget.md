# 专利域抑制标记预算（TD-PAT-010）

测量日期：2026-11-29。口径是 `packages/patent/*/src` 下所有 `.ts` 文件，按行计数，与 `pnpm run verify-tech-debt-counters` 新增的两项专利域计数一致。

## 结论

专利域现有 **351 行 `v8 ignore`** 与 **58 行 `typescript/require-await` 禁用**。两类标记都有明确理由，没有发现「先关规则再补理由」的裸抑制。预算按「不净增」管理：新增一条必须同时删除一条，或在同一改动里更新台账并给出覆盖证据。`v8 ignore` 的 351 行占全仓 1,357 行的 25.9%，比例高于专利域源码占比，但其中 193 行集中在 `patent-tools` 的附图与工作流输出代码，属于渲染/执行边界的不可达分支。

## `v8 ignore` 构成

| 形态 | 行数 | 说明 |
| --- | ---: | --- |
| `v8 ignore next` | 275 | 单行抑制；275 条全部带 `--` 理由 |
| `v8 ignore start` | 38 | 区间起点；38 条全部带 `--` 理由 |
| `v8 ignore stop` | 38 | 区间终点；与起点成对 |
| 合计 | 351 | 与计数门禁一致 |

按包分布：

| 包 | `v8 ignore` | `require-await` |
| --- | ---: | ---: |
| `patent-tools` | 193 | 23 |
| `patent-core` | 64 | 29 |
| `patent-teams` | 28 | 0 |
| `patent-rule` | 18 | 0 |
| `patent-document` | 16 | 0 |
| `patent-knowledge` | 11 | 1 |
| `writing-patterns` | 10 | 0 |
| `patent-workflow` | 5 | 3 |
| `patent-deadline` | 2 | 0 |
| `patent-filing` | 2 | 0 |
| `patent-data` | 1 | 0 |
| `tool-literature` | 1 | 1 |
| `patent-law` | 0 | 1 |
| `methodology`、`patent-fees`、`patent-index-asset` | 0 | 0 |

按理由归纳，主要形态是：闭合联合的 `assertNever` 兜底、schema 已拒绝的输入、注册表/构建器必然写入的键、子进程与平台差异分支、JSON 解析只抛 `Error` 的分支。它们护住的是「类型系统与运行时校验已排除，但覆盖率工具看不到」的分支，不是未测试的业务路径。

## `require-await` 构成

| 契约 | 行数 |
| --- | ---: |
| `StageHandler.execute` | 29 |
| `ToolDefinition.execute` | 14 |
| `GraphNode` | 5 |
| `CheckpointStore` | 4 |
| `WorkflowRunStore` | 3 |
| `StageExecutor` | 1 |
| 公开导出（`InstallResult`） | 1 |
| `PatentModelPort.stream` | 1 |
| 合计 | 58 |

58 条全部是「接口要求返回 Promise，实现本身同步」。没有一条是为了绕过真正的异步遗漏；`execute` 的同步实现返回 `Promise.resolve` 等价值，调用方按契约 `await`。删除这些禁用的前提是改契约，而不是改实现。

## 预算规则

1. **净增为零**：新增一条 `v8 ignore` 或 `require-await` 必须删除同域一条，或在同一改动里更新 `docs/TECH_DEBT.md` 的两项专利域计数并说明为什么净增。
2. **`v8 ignore` 必须带理由**：`next` 与 `start` 都要有 `--` 后的具体原因；`stop` 与 `start` 成对。理由要说清运行时为什么到不了，而不是复述代码。
3. **`require-await` 必须点名契约**：理由写成「哪个接口要求 Promise」，不写「lint 要求」。没有契约依据的同步实现应改成非 `async`，由调用方决定是否包一层。
4. **测试不在预算内**：`packages/patent/*/tests` 当前 0 条 `v8 ignore`；新增测试型抑制按普通测试代码审查，不计入本预算。
5. **计数即门禁**：`verify-tech-debt-counters` 的两项专利域计数按 tracked 文件复算并与台账精确比对。任何增删都会失败，直到台账在同一改动里更新。这条把「预算」变成可机检事实，避免再次出现 09-27 那种手写计数过期。

## 后续提案

`ToolDefinition.execute` 的 14 条与 `StageHandler` 的 29 条占 `require-await` 的 74%。可行的收敛方向是让 SDK 的工具/阶段执行契约接受 `T | Promise<T>`，由执行管线统一 `await`；这样同步实现不再需要 `async`，29 + 14 条禁用可以删除。该改动跨包，触及公开 SDK 类型与全部工具实现，单独走提案与评审，见 [工具执行契约接受同步返回值](../../../.agents/notes/proposed/architecture/2026-11-29-tool-execute-sync-return.md)。

## 风险

- 精确计数会在补合法兜底时制造摩擦；处理方式是在同一改动里更新台账并写明理由，而不是放宽门禁。
- 351 行里 193 行集中在 `patent-tools`。若附图渲染继续增长，先看能否把不可达分支收进类型或运行时前置校验，再考虑提高预算。
- 本预算只约束数量，不评价单条抑制的质量；质量仍由代码审查与 `verify-suppression-reasons` 的邻近理由规则承担。
