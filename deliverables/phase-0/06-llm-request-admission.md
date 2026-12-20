# LLM 终端请求准入原型结果

日期：2026-12-20
分支：codex/patent-case-protocol

## 已实现

- packages/llm/llm/src/index.ts 新增 llm/request-admission 串行事件，位置在 llm/stream 路由、模型默认值解析之后，文件或图片投影以及适配器调度之前。
- packages/llm/llm/src/types.ts 新增 LlmRequestDenial；每个监听器返回拒绝或 undefined。所有监听器都允许时请求才继续，第一个拒绝停止后续监听器。
- 拒绝通过 LlmError.fromFailure 回到原调用方，适配器不执行；监听器异常也阻止适配器。
- packages/llm/llm/src/error.ts 增加非重试失败码 REQUEST_BLOCKED。
- 真实 Agent 循环和 prepared call 都经过该终端检查；Agent 重试会重新进入检查。
- 现有 llm/stream 保持路由和包装用途，不承担最终策略检查。
- 准入在提供方故障处理之外执行；策略拒绝或监听器异常作为中间件失败向外传播，不进入 Agent 请求恢复。
- 准入前后检查取消信号，取消后不会调用适配器；直接调用请求向监听器提供隔离的深度不可变副本，适配器仍收到未被监听器修改的原始数据。

## 证据

新增测试：

- packages/llm/llm/tests/request-admission.spec.ts：无监听兼容、拒绝不调用适配器、路由后的最终提供方、提前返回的流不触发准入、prepared call、监听释放、串行多策略、异常失败关闭、等待期间取消、不可变请求。
- packages/core/agent-loop/tests/llm-request-admission.spec.ts：真实 Agent 首次请求和重试再次准入。

已运行命令：

- pnpm exec vitest run packages/llm/llm/tests/request-admission.spec.ts packages/core/agent-loop/tests/llm-request-admission.spec.ts
- 结果：2 个测试文件、10 个测试通过。
- pnpm run typecheck
- 结果：5 个编译面通过。
- pnpm exec vitest run packages/llm/llm/tests packages/core/agent-loop/tests
- 结果：45 个测试文件、856 项测试通过。
- pnpm run lint
- 结果：通过。
- pnpm run test:docs
- 结果：31 个文档门禁通过。
- pnpm run build
- 结果：11 个构建门禁通过。
- pnpm run verify-translation-pairing .agents/notes/proposed/architecture/2026-12-20-llm-request-admission.md
- 结果：英中配对一致。

## 当前边界

- 这是通用终端准入扩展，尚未实现专利案件策略插件。当前没有案件来源、限制代次或清洁会话判断逻辑。
- 原生提供方适配器不得在网络调用内部自行重试而未经准入；现有运行时重试在 Agent 循环产生新调用，已测试会重新检查。接入真实提供方时仍须逐个核对适配器。
- 通用文件工具与网络工具的 tools/pre-execute 保护尚未实现。
- 该扩展只约束遵守 DSH 模型 API 的提供方。绕过 DSH API 直接发起网络请求的插件不在保护范围。
