# Agent Note: Patent tools follow the calling Agent's model route

Status: implemented

[English](2026-12-09-patent-tools-follow-agent-model-route.md) | 中文

## Problem

`triz_contradiction_analysis` 报出 `no adapter registered for provider "our-free-model"`，而同会话本身运行在 `deepseek-account/deepseek-flash` 上。专利工具在插件加载时一次性解析模型路由，来源是宿主 `agentDefaultModel` 选择（[model-route.ts](../../../../packages/patent/patent-tools/src/model-route.ts)、[wiring.ts](../../../../packages/patent/patent-tools/src/wiring.ts)）。该选择是持久化在 profile 中的部署默认值，与会话实际使用的模型相互独立。默认值残留了一个其插件已被卸载的 provider，于是所有依赖 LLM 的专利工具都被路由到没有注册适配器的 provider，尽管 Agent 自身的请求一切正常。由于路由在加载时被冻结，进程运行期间修复该默认值的模型切换也到不了这些工具；同一会话里 `patent_workflow_run` 记录了十五次空模型调用，并有六个阶段降级。

## Decision

依赖 LLM 的专利工具所用模型端口跟随调用方 Agent 的当前模型。[loggedPatentModel](../../../../packages/patent/patent-workflow/src/model-call-log.ts) 读取 `agent.model.current()`，当端口支持 `withRoute` 时把调用路由到该选择；随后绑定会话的端口把实际 provider 与 model 记入 `patent/model-call`。部署默认端口在每次调用开始时才解析 `agentDefaultModel.currentSelection()`，而不是在插件加载时，因此加载之后改变的默认值无需重载即可生效。显式配置的 `Config.provider` 与 `Config.model` 仍然优先于两者：部署要钉住模型就钉住。`analyze_patent_figure` 保留加载时解析的附图门控路由，因为它的图片模态门禁与实际调用必须走同一条路由。

## Alternatives considered

**保留部署默认值，只把它改成逐调用重解析。** 这能修掉观察到的故障，但用户在会话里选过模型时，工具仍会走另一条路由。正是这个双真值源让健康的会话与损坏的工具并存。

**把包括显式 Config 路由在内的所有端口都改走 Agent 模型。** 钉住的部署路由是关于成本或能力的部署决策；用会话切换覆盖它会让配置说谎。

**让 `analyze_patent_figure` 也跟随 Agent 模型。** 它的图片输入门禁在调用前检查路由的模态。若实际调用走的是另一个模型，图片就可能到达门禁已经拒绝的模型。

## Consequences

会话里的专利工具运行在用户可见的同一模型上，模型切换对下一次工具调用即生效。陈旧的部署默认值不再能造成“Agent 正常、工具损坏”的分裂；只有 Agent 没有命名模型时才会查询它。反过来，在运维希望后台专利任务使用更便宜的部署默认值的地方，工具现在会继承会话模型——这类部署必须显式钉住 `provider` 与 `model`。`patent/model-call` 事件记录实际使用的选择，因此会话模型与工具模型不一致的情况仍可从会话日志诊断。
