# Agent Note: 工作流恢复协议补齐材料摘要与 executor 取消

Status: implemented

[English](2026-12-02-patent-workflow-recovery-contract.md) | 中文

## 问题

中断运行的恢复点记录了管线状态，却没有记录首次运行收到的材料。续跑把调用方的新上下文展开到恢复态之上，上下文里的材料键（`input`、`claims`）会替换恢复态中的首次材料；当已完成阶段的 id 与材料键同名时，它还会替换该阶段的产出。续跑既无法从恢复记录读到初始材料事实，也分不清本次材料与暂停运行使用的材料。

`StageExecutor` 也没有取消通道。`runStageOnce` 把信号交给原子 handler，却只用三个参数调用 executor，原子阶段只能在返回后、下一个阶段边界才观察到取消。图适配器持有节点的信号，同样没有传下去。

## 决定

**恢复点携带可选的初始材料摘要。** `WorkflowRunRecovery.materials` 记录首次运行非空 `input` 与 `claims` 的 `sha256` 前 16 位摘要，与 `RevisionRecord` 使用同一摘要函数。首次运行从上下文采集；续跑沿用已记录的摘要，本次上下文不会改写它；缺少该字段的旧记录从恢复态一次性回退提取。首次运行没有材料时字段缺席。

只记录摘要。材料全文已在恢复态中，也在暂停运行自己的记录里——续跑用新 run id 另存，不改旧记录；再在每次暂停时复制一遍只会把记录里最大的值翻倍，换不到恢复态尚未提供的事实。

**续跑保护已完成阶段的产出。** 调用方上下文覆盖恢复态的键，但结果前缀里已执行阶段的 id 除外。与材料键（`input`）同名的阶段保留自己的产出，`consumes` 与回退摘要读到的是上游事实，而不是本次材料文本。没有同名阶段的材料键仍取本次值——本次材料正是这样进入执行的。

**`StageExecutor` 以第四个参数接收本次运行的信号。** `runStageOnce` 传 `options.signal`，图适配器传引擎为节点派生的信号，链式阶段执行器把它转交提供方调用。信号已中止时，executor 自身的失败一律按取消处理：`AbortError` 或其它拒绝都转成 `StageCancelledError` 而不重试，每次尝试前也先检查信号。因此 handler 或 executor 发起的取消不会消耗重试预算，也不会写降级产出。

持久化变更是同版本的：字段可选，旧记录保持有效，读取方把缺席视为未记录。`docs/persistence-changes/2026-12-02-patent-recovery-materials.md` 已登记该变更。

## 放弃的方案

**把材料全文存进恢复点。** 拒绝：恢复态已经包含它，每次暂停都会按材料大小增长。恢复协议需要回答的是「材料在两次运行之间有没有变」，摘要即可回答，不需要第二份副本。

**续跑时保留恢复态材料，把本次材料放到另一个键。** 拒绝：调用方上下文就是本次运行的执行上下文，executor 读 `ctx.input` 与 `state.input` 作为材料，挪键会改变每个消费方的读法。把首次摘要留在恢复记录里，同样能分离两个事实，且不改变阶段读材料的方式。

**保护恢复态的所有键，而不是已完成阶段的产出。** 拒绝：那样续跑永远无法替换调用方明确给出的材料，调用方还得先删掉首次运行的上下文才能传新材料。

**新增一种可取消的 executor 类型或包装层。** 拒绝：一个可选参数就能让现有三参 executor 保持可赋值，而 manifest 与图两个调用点就是全部面。

## 后果

`patent/workflow-run` 会话事件现在可以携带 `recovery.materials`；旧记录不带该字段也能回放。续跑即使本次上下文给了不同材料，报告的仍是首次运行的摘要。

到达 executor 的取消现在无论 executor 抛什么错误都以 `StageCancelledError` 拒绝整次运行，与 handler 路径一致。忽略信号的 executor 仍保留阶段边界上的既有行为。

## 测试

- `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-recovery.spec.ts` — 暂停时写材料摘要、续跑不覆盖与材料键同名的阶段产出、跨续跑暂停保留初始摘要、旧记录读取与摘要回退提取。
- `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-degradation.spec.ts` — executor 收到信号，阶段内取消不重试也不执行后续阶段；并行组内取消在进入下一阶段前中止运行。
- `pnpm exec vitest run packages/patent/patent-core/tests/graph/adapter.spec.ts` — 图适配器把节点信号交给 executor。

## 关联

- [F-PAT-118 证据](../../../../docs/code-review/12-patent-r2/10-external-evidence.md) — 本次契约扩展关闭的评审发现。
- [持久化变更记录](../../../../docs/persistence-changes/2026-12-02-patent-recovery-materials.zh.md) — 已登记的持久化类型变更。
