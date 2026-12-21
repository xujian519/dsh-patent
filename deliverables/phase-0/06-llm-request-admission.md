# LLM 终端请求准入原型结果

日期：2026-12-20
分支：codex/patent-case-protocol

## 已实现

- packages/llm/llm/src/index.ts 新增 llm/request-admission 串行事件，位置在 llm/stream 路由、模型默认值解析之后，文件或图片投影以及适配器流分派之前；模型解析和适配器准备（prepareCall）可能已执行，含内容的适配器流不会收到请求。
- packages/llm/llm/src/types.ts 新增 LlmRequestDenial；每个监听器返回拒绝或 undefined。所有监听器都允许时请求才继续，第一个拒绝停止后续监听器。
- 拒绝通过 LlmError.fromFailure 回到原调用方，适配器流不执行；监听器异常也阻止适配器流分派。
- packages/llm/llm/src/error.ts 增加非重试失败码 REQUEST_BLOCKED。
- 真实 Agent 循环和 prepared call 都经过该终端检查；Agent 重试会重新进入检查。
- 现有 llm/stream 保持路由和包装用途，不承担最终策略检查。
- 准入在提供方故障处理之外执行；策略拒绝或监听器异常作为中间件失败向外传播，不进入 Agent 请求恢复。
- 准入前后检查取消信号，取消后不会调用适配器流；有监听器时，直接调用请求向监听器和适配器流提供同一份隔离的深度不可变副本，Agent 循环请求复用已深度冻结对象；没有监听器时直接调用请求跳过分离复制。

## 证据

新增测试：

- packages/llm/llm/tests/request-admission.spec.ts：无监听兼容与跳过复制、拒绝不调用适配器流、路由后的最终提供方、提前返回的流不触发准入、prepared call、监听释放、串行多策略、异常失败关闭、等待期间取消、不可变请求与等待期间修改隔离。
- packages/core/agent-loop/tests/llm-request-admission.spec.ts：真实 Agent 首次请求和重试再次准入。

已运行命令：

- pnpm exec vitest run packages/llm/llm/tests/request-admission.spec.ts packages/core/agent-loop/tests/llm-request-admission.spec.ts
- 结果：2 个测试文件、13 个测试通过。
- pnpm run typecheck
- 结果：5 个编译面通过。
- pnpm exec vitest run packages/llm/llm/tests packages/core/agent-loop/tests
- 结果：45 个测试文件、857 项测试通过。
- pnpm run lint
- 结果：通过。
- pnpm run test:docs
- 结果：31 个文档门禁通过。
- pnpm run build
- 结果：11 个构建门禁通过。
- pnpm run verify-translation-pairing .agents/notes/proposed/architecture/2026-12-20-llm-request-admission.md
- 结果：英中配对一致。

## 当前边界

- 通用终端准入由 `patent-case-policy` 消费：绑定会话按全部案件资源与当前限制代次评估，未绑定清洁会话保持原行为；手工粘贴进未绑定会话的文本不能仅凭内容判定案件来源。
- 准入在模型解析与适配器服务准备之后执行；拒绝前可能已发生模型元数据解析相关提供方 I/O，含案件内容的适配器流不会启动。
- 运行时重试在 Agent 循环产生新调用并重新检查；DeepSeek 适配器在上传重试和过期文件替换请求前重新调用同一准入，拒绝和监听器异常均不再发送物理请求。后续自行重试的适配器必须使用 `PreparedAdapterCall.stream(options, admission)` 的同一回调。
- 通用文件和网络工具由 `patent-case-policy` 的 `tools/pre-execute`、单调 guard 与 `tools/execute` 保护，未适配工具在受管会话中失败关闭。
- 该扩展只约束遵守 DSH 模型 API 的提供方。绕过 DSH API 直接发起网络请求的插件不在保护范围。
