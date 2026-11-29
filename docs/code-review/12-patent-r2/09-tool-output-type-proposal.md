# 工具渲染函数的输出类型方案（TD-PAT-002）

评估日期：2026-11-29。结论：**先让输出 schema 成为唯一真源，再从 schema 推导渲染函数的参数类型**。直接把手写的宽松内联类型换成 `*Output` 会在若干工具上类型不兼容，原因是 schema 比 `*Output` 更松，不是 `defineTool` 缺少泛型。

## 问题

专利工具的渲染函数用两种方式声明参数：一部分用导出的 `*Output`，一部分重新写一份内联对象类型。两份声明会漂移，且漂移不会被工具 schema 发现，因为渲染函数只接收 `defineTool` 推断出的值。

以 `patent_metadata` 为例：

- `PatentMetadataOutput` 声明 `data: JsonValue | null`（必填）。
- `renderMetadata` 的内联类型声明 `data?: unknown`（可选）。
- `output.schema` 的 `data` 是 `{ type: 'json' }`，未标 `required`。

三处对同一个字段给了三种口径。运行时每次都写入 `data`（失败时为 `null`），所以 schema 的「可选」是失真的。

## 实测

把 `renderMetadata` 的参数直接改成 `PatentMetadataOutput`，`tsc` 报：

```text
error TS2345: Argument of type '{ … data?: JsonValue … }' is not assignable to parameter of type 'PatentMetadataOutput'.
  Property 'data' is optional in type '{ … data?: JsonValue … }' but required in type 'PatentMetadataOutput'.
```

在同一 schema 上给 `data` 加 `required: true` 后，同一改动通过类型检查。由此可以确定：阻塞点是 schema 与输出类型不一致，`defineTool` 的输出推断本身是正确的。

## 方案

按工具逐个执行三步：

1. 把输出 schema 从 `defineTool({ output: { schema: { … } } })` 中提升为模块级 `const …_OUTPUT_SCHEMA = { … } as const`。
2. 把导出的 `*Output` 改为 `InferValue<typeof …_OUTPUT_SCHEMA>`；运行时总会写入的字段在 schema 里标 `required: true`，确实可缺的字段保持可选。
3. 渲染函数参数改用该 `*Output`，删除内联对象类型。

这样 schema、输出类型和渲染参数只有一份定义，漂移会在 `tsc` 处失败。第 2 步会改变部分导出类型的可选性，属于类型面变更；对 `patent_metadata` 的 `data` 而言，这是把运行时事实写回类型。

先以 `patent_metadata` 与 `patent_eval` 两个工具试点，确认：

- `InferValue` 在 16 层推断上限内能表达完整输出；
- `*Output` 的使用方（工具测试、`patent-teams` 等）在类型收紧后仍通过；
- 工具 schema 的差异只有预期的 `required` 数组，没有字段顺序或描述变化；
- 快照侧车的 `tool-schemas.expected.json` 只在对应工具上刷新。

试点通过后按工具逐个覆盖；不能无损推导的工具先补字段级 schema。

## 试点结果（2026-11-29）

`patent_metadata`、`patent_eval` 与 `parse_office_action` 已完成：

- `patent_metadata`：schema 提升为 `PATENT_METADATA_OUTPUT_SCHEMA`，`data` 标 `required: true`（运行时两条分支都写，失败为 `null`）；`PatentMetadataOutput` 改为 `InferValue` 推导，`renderMetadata` 参数同步，字段说明随 schema 常量保留。
- `patent_eval`：schema 提升为 `PATENT_EVAL_OUTPUT_SCHEMA`，渲染参数改用推导出的 `PatentEvalToolOutput`。领域层 `PatentEvalOutput` 把 `details` 收窄为评分维度，schema 只能把它描述为开放 JSON；因此领域类型不迁入 schema，`defineTool` 对 execute 返回值的检查仍保证两者兼容。
- `parse_office_action`：导出类型原本就是 `{ parsed: JsonValue; summary: string }`，与 schema 一致；改为推导后类型不变，作为第三个无损样本。

验证：`tsc -b packages/patent/patent-tools`；`data-tools`、`pure-tools`、`drafting-engine`、`parse-office-action` 共 169 例通过；三个改动文件在包级覆盖率运行中为 100%；`typecheck` 5 门、`lint` 0 警告 0 错误；`verify-tool-catalog` 与 11 个专利快照（321 例跳过）通过。输出 schema 不进入请求头，`tool-schemas.expected.json` 无变化。

剩余 7 处不能用同一机械改法：

- `claim-chart-build`、`evaluate-evidence`、`domain-check`、`generate-structure-figure`、`search-patent-figure`、`patent-case-search`、`patent-plan-task` 的导出 `*Output` 带领域类型（`ClaimChart`、`SearchStrategy`、`PlanTaskState`、`DomainCheckDomain` 等），对应 schema 字段是 `{ type: 'json' }` 或宽泛 `string`。改成 `InferValue` 会把公开类型放宽到 `JsonValue`/`string`；让渲染函数直接接收现有 `*Output`，又会因 schema 更宽而通不过 `tsc`。两条路都要求先把这些字段写成字段级 schema，属于逐工具的契约设计。
- 这 7 处的内联渲染类型用 `unknown` 接收 JSON 字段，与 schema 推断值一致，当前不会让渲染函数拿到类型不允许的值；风险在导出类型宣称了运行时未校验的精度。

## 考虑过的替代方案

**给 `defineTool` 增加输出值泛型，渲染函数直接声明 `*Output`。** 否决：这等于让调用方断言 schema 与 `*Output` 等价，把不一致藏到断言后面。当前失败案例证明两者确实不一致，泛型只会掩盖它。

**只改内联类型，不动 schema。** 否决：`renderMetadata` 的内联类型比 `*Output` 宽，改窄会立刻失败；改 `*Output` 为更宽的类型则是把 schema 的失真写进公开类型。根因在 schema。

**把 10 个输出 schema 一次性精确到字段级。** 否决为本轮做法：一次性改动会同时改变多个模型可见 schema 与快照，难以逐项复核。按工具试点、逐批刷新，能把每处 `required` 变化与其运行时事实对上。

**保留内联类型，只加一致性测试。** 否决：测试只能比较字段名，无法证明可选性、联合类型与嵌套结构一致；类型推导本身就是更强的检查。

## 验收标准

- 试点的三个工具不再有内联对象参数类型，`*Output` 由 schema 推导（`patent_eval` 的渲染值类型为模块内的 `PatentEvalToolOutput`）。
- `pnpm run typecheck` 通过；工具测试与 `patent-teams` 的消费方通过。
- 工具 schema 的 diff 只包含预期的 `required` 变化；`verify-tool-catalog` 与 `test:snapshot -t patent` 通过，快照只刷新对应工具。
- 没有新增 `as`、`as unknown` 或 `@ts-expect-error`。

## 风险

- **模型可见 schema 变化**：给字段加 `required` 会改变工具输出 schema。它不改变模型看到的文本，但会改变工具契约的校验面；需要按模型可见变更登记并刷新侧车。
- **导出类型收紧**：`*Output` 从手写接口变成推导类型后，可选性可能变化。下游若依赖旧的宽松类型，会在升级时失败；这是把真实契约暴露出来，升级指南应列出受影响的类型。
- **推断深度**：`InferValue` 在 16 层后回落到 `JsonValue`。深层嵌套的输出会在该层失去精度，试点要确认两个工具都不触及上限。
- **schema 引用**：提升为模块级 `const` 后，若 schema 引用同文件的函数或运行时常量，注意初始化顺序；纯字面量 schema 不受影响。
