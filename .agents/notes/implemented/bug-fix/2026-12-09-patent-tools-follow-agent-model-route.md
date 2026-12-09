# Agent Note: Patent tools follow the calling Agent's model route

Status: implemented

English | [中文](2026-12-09-patent-tools-follow-agent-model-route.zh.md)

## Problem

`triz_contradiction_analysis` failed with `no adapter registered for provider "our-free-model"` while the session itself ran on `deepseek-account/deepseek-flash`. The patent tools resolved their model route once, when the plugin loaded, from the host `agentDefaultModel` selection ([model-route.ts](../../../../packages/patent/patent-tools/src/model-route.ts), [wiring.ts](../../../../packages/patent/patent-tools/src/wiring.ts)). That selection is a deployment default persisted in the profile, independent of the model a session uses. A default left naming a provider whose plugin had since been unmounted routed every LLM-backed patent tool to a provider with no registered adapter, even though the Agent's own requests were healthy. Because the route was captured at load, the model switch that repaired the default mid-process did not reach the tools either; `patent_workflow_run` recorded fifteen empty model calls and degraded six stages in the same session.

## Decision

The model port used by the LLM-consuming patent tools follows the calling Agent's current model. [loggedPatentModel](../../../../packages/patent/patent-workflow/src/model-call-log.ts) reads `agent.model.current()` and, when the port supports `withRoute`, routes the call through that selection; the session-bound port then records the actual provider and model in `patent/model-call`. The deployment-default port resolves `agentDefaultModel.currentSelection()` when each call starts instead of at plugin load, so a default changed after load takes effect without a reload. An explicit `Config.provider` and `Config.model` still win over both: a deployment that pins a model pins it. `analyze_patent_figure` keeps its gated figure route resolved at load, because its image-modality gate and its wire route must stay the same route.

## Alternatives considered

**Keep the deployment default and only re-resolve it per call.** This repairs the observed failure, but tools would still follow a different model than the session whenever a user picked one for this conversation. The split source is what let a healthy session run alongside broken tools.

**Route every port, including an explicit Config route, through the Agent model.** A pinned deployment route is a deliberate deployment choice about cost or capability; overriding it with a session switch would make the configuration lie.

**Make `analyze_patent_figure` follow the Agent model too.** Its image-input gate checks the route's modalities before the call. Routed through a model different from the one gated, an image could reach a model the gate rejected.

## Consequences

A session runs its patent tools on the model it visibly uses, and a model switch applies to the next tool call. A stale deployment default can no longer break the tools while the Agent works; it is consulted only when the Agent names no model. Conversely, tools now inherit a session's model even where an operator wanted a cheaper deployment default for background patent work — such a deployment must pin `provider` and `model` explicitly. The `patent/model-call` events record the selection actually used, so a mixture of session and tool models stays diagnosable from the session log.
