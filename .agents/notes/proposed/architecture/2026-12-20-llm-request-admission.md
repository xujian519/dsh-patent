# Agent Note: Admission checks before every model attempt

Status: proposed

English | [中文](2026-12-20-llm-request-admission.zh.md)

## Problem

Patent case restrictions apply to model requests produced by the Agent and by tools. The LLM runtime already has an llm/stream waterfall around each call. That waterfall intentionally lets listeners change routing, wrap streams or supply their own stream, so a policy check located there is not final: a later listener can change the provider, or an earlier listener can avoid the default adapter without passing through the policy listener.

The Agent retry policy also creates later attempts. Checking only the first Agent attempt or each provider implementation would leave different ways to send excluded material. The admission point therefore belongs to the terminal runtime path that starts a real provider attempt, not to routing middleware.

## Proposal

Keep llm/stream for routing and stream wrapping. Add a separate provider-neutral admission step inside the LLM runtime after stream routing is fixed and before an adapter stream receives the content-bearing request. Run it for every call that reaches an adapter stream and for every runtime-created physical attempt, including retries.

The admission step is a serial veto, not a waterfall. Each listener receives a detached, deeply immutable copy of the final provider, model, session identity, message and tool content, and cancellation signal. It returns undefined to let later listeners run, or REQUEST_BLOCKED with a user-facing reason. Every listener must allow for the request to proceed; an allow value cannot short-circuit other policy listeners. The check cannot change the provider, model, messages, tools or request configuration. An adapter that owns internal retries must invoke the same admission for each physical attempt or leave retries to the runtime.

The Agent loop, patent tools and direct LLM callers continue to use the normal LLM API. Denial or admission failure escapes as middleware failure before the provider stream starts and is not offered to provider retry recovery or recorded as an assistant message. A later new request evaluates current case restrictions instead of reusing an earlier allow result.

Policy plugins identify governed material by explicit case references and generated request inputs, then decide whether the destination, purpose and restriction generation permit the request. A clean session without excluded or unknown case material can continue. A local route is allowed only by explicit policy, not because its model name is unfamiliar.

## Alternatives considered

**Use the existing llm/stream waterfall as the admission point.** Routing listeners can change the destination after an earlier check, and stream wrappers can avoid the default adapter. The existing extension remains correct for routing, not final policy admission.

**Use agent/request.** That waterfall runs before final messages and tools are derived and cannot inspect the content being sent.

**Check each provider adapter.** Provider-owned retries and independent model ports would duplicate or omit the check, and a new provider could bypass it.

**Filter or rewrite messages.** Silent removal changes what the model sees relative to the recorded session and weakens reconstructability. The first implementation refuses an unsafe request and directs callers to a clean session.

## Acceptance criteria

- With no admission listener, existing LLM behavior, routing and request bytes remain unchanged.
- A routing listener can change the provider, and the admission listener observes the final provider before adapter stream dispatch.
- Agent-originated requests, tool requests and direct LLM callers use the same terminal admission point.
- A short-circuiting stream wrapper performs no provider I/O; every request that reaches an adapter passes admission first.
- Denial happens before provider stream dispatch; a provider failure that causes an Agent retry is followed by a new admission check.
- Denial and admission-listener exceptions are not offered to provider retry recovery.
- A denial produces a typed caller failure and a durable session outcome without fabricating an assistant message.
- Clean sessions and explicitly permitted local routes continue to work.
- Listener disposal and ordering follow serial dispatch; every allowing listener returns undefined, the first denial stops admission, and a thrown listener error fails closed.
- A direct caller mutation after admission starts does not change the frozen snapshot sent to the adapter.

## Risks

Policy checks need explicit material references for governed content; arbitrary text cannot acquire reliable case identity from surface matching alone. The first integration must retain explicit material references and generated inputs. For direct requests, the detached immutable copy scales with message and tool content size; Agent-loop requests reuse their deep-frozen object. The check must not resend or decode external attachments. The extension governs trusted installed policy plugins; it is not a sandbox against a user who disables the plugin or calls a provider outside DSH Patent.
