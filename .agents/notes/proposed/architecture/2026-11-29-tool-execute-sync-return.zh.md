# Agent Note：允许工具与阶段执行器返回值或 Promise

状态：提案

[English](2026-11-29-tool-execute-sync-return.md) | 中文

## 问题

`ToolDefinition.execute` 与 `StageHandler.execute` 都声明 `Promise<T>`，于是确定性的工具或阶段即使同步算出结果也必须写成 `async`。专利域为此背了 43 条 `typescript/require-await` 禁用：14 条在 `ToolDefinition.execute`，29 条在 `StageHandler.execute`。每条禁用都在重复同一句契约，读者也分不清「刻意的同步实现」与「漏了 `await` 的 async 函数」。

契约比实现需要更宽。管线里的每个调用方本来就会 `await` 结果，`defineTool` 也把用户函数包进 async 方法，因此这些调用点并没有从 Promise 要求中得到任何东西。

## 提案

把两个契约声明为 `T | Promise<T>`：

```ts ignore-check
interface ToolDefinition<S, O> {
  execute(args: InferArgs<S>, exec: ToolRunContext): InferValue<NoInfer<O>> | Promise<InferValue<NoInfer<O>>>
}
```

`StageHandler.execute` 采用同一联合。执行器与 `defineTool` 继续 `await` 一次；这会把同步抛错规整为 rejected promise，落点与今天的 async 抛错相同。

改动分阶段：

1. 放宽两个公开接口与 `DefineToolOptions.execute` 的签名。运行期行为不变：`defineTool` 仍返回 async 方法并 `await` 用户结果。
2. 增加类型层用例，证明同步实现与 async 实现都满足选项类型；增加运行期用例，证明同步抛错与异步拒绝走同一错误路径。
3. 删除专利域 43 条禁用。每个实现去掉 `async` 并直接返回值；调用异步辅助函数的阶段保留 `async`。
4. 如果 TypeScript 或 Python SDK 暴露了 `ToolDefinition` 或阶段契约，同步更新两侧投影。Session 事件输出不变。

共享的 `MaybePromise<T>` 别名应放在拥有工具契约的包中，由 `StageHandler` 导入，而不是再声明一份联合。

## 考虑过的替代方案

**保留 async 契约与禁用。** 作为终态否决：这些禁用本身准确，但重复了 43 次，而且让同步实现与漏写 `await` 无法区分。如果分阶段改动停在第 1 步，这是回退方案。

**把 `execute` 全部改成同步。** 否决：真实工具会调用子进程、网络与模型。同步契约会迫使这些调用方阻塞或手工包结果。

**新增 `executeSync` 与 `executeAsync` 两个方法。** 否决：注册表与管线要按定义提供了哪个方法分支，每个消费方都要带两种形状。单一联合保持一条派发路径。

**只改 `ToolDefinition`，`StageHandler` 保持 async。** 仅当阶段接口所在的包无法接受该依赖方向时，第一刀才这样切；否则两个契约应一起移动，因为 29 条禁用写的是同一个理由。

## 验收标准

- 确定性工具与确定性阶段不需要 `async` 即可编译；异步工具与阶段保持原样编译。
- 管线用同一错误路径捕获同步抛错与异步拒绝，错误码与报告一致。
- [专利抑制预算](../../../../docs/code-review/12-patent-r2/07-suppression-budget.md)点名的 43 条 `require-await` 禁用消失；`lint.patent-require-await` 变为 15，即剩余非工具契约的计数。
- `pnpm run test:snapshot -t patent` 通过且预期输出不变；工具 schema、渲染结果与 Session 事件完全一致。
- 投影更新后，TypeScript 与 Python SDK 的预期输出一致。

## 风险

- **同步抛错的时机改变。** 依赖「拒绝的 promise 在后续 tick 才被观察到」的调用方，现在会在 `await` 表达式内看到抛错。执行器 `await` 该联合，因此可观察路径仍是拒绝；但不 `await` 而直接检查返回值的调用方会看到抛出。契约应写明调用方必须 `await`。
- **类型推断变宽。** 联合返回可能让泛型辅助函数需要 `Awaited<ReturnType<...>>`。分阶段的类型用例应在删除禁用前抓出受影响的辅助函数。
- **SDK 表面。** `ToolDefinition` 是已发布的包类型。放宽返回类型对实现方与 `await` 的调用方源码兼容，但属于外部可感知的类型变更；如果 SDK 再导出该接口，需要升级指南条目。
- **部分迁移。** 把 `StageHandler` 留在旧契约会保留 29 条禁用，并让预算规则更难读。本提案把两个接口视为一个决定。
