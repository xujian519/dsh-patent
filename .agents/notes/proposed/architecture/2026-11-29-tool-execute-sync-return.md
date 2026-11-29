# Agent Note: Let tool and stage executors return a value or a promise

Status: proposed

English | [中文](2026-11-29-tool-execute-sync-return.zh.md)

## Problem

`ToolDefinition.execute` and `StageHandler.execute` both declare `Promise<T>`, so a deterministic tool or stage has to be `async` even when it computes its result synchronously. The patent domain carries 43 `typescript/require-await` suppressions for exactly this reason: 14 on `ToolDefinition.execute` and 29 on `StageHandler.execute`. Each suppression restates the same contract, and a reader cannot tell a deliberate synchronous implementation from an async function that forgot to await.

The contract is wider than the implementations need. Every caller in the pipeline already awaits the result, and `defineTool` wraps the user function in an async method, so the promise requirement buys nothing at those call sites.

## Proposal

Declare both contracts as `T | Promise<T>`:

```ts ignore-check
interface ToolDefinition<S, O> {
  execute(args: InferArgs<S>, exec: ToolRunContext): InferValue<NoInfer<O>> | Promise<InferValue<NoInfer<O>>>
}
```

`StageHandler.execute` takes the same union. The executor and `defineTool` keep awaiting once, which already normalizes a synchronous throw into a rejected promise at the same point where an async throw is caught today.

The change is staged:

1. Widen the two public interfaces and the `DefineToolOptions.execute` signature. Keep the runtime behavior: `defineTool` still returns an async method and awaits the user result.
2. Add type-level cases that a synchronous implementation and an async implementation both satisfy the options type, and runtime cases that a synchronous throw and an async rejection surface through the same error path.
3. Remove the 43 patent-domain suppressions. Each implementation drops `async` and returns the value directly; stages that call async helpers keep `async`.
4. Update the TypeScript and Python SDK projections if either exposes `ToolDefinition` or the stage contract. Session-event output does not change.

A shared `MaybePromise<T>` alias should live in the package that owns the tool contract, with `StageHandler` importing it rather than declaring a second union.

## Alternatives considered

**Keep the async contract and the suppressions.** Rejected as the end state: the suppressions are accurate but repeat 43 times, and they make the synchronous case indistinguishable from a missing `await`. The status quo is the fallback if the staged change stalls after step 1.

**Make `execute` synchronous everywhere.** Rejected: real tools call subprocesses, the network, and the model. A synchronous contract would force those callers to block or to wrap results by hand.

**Add separate `executeSync` and `executeAsync` methods.** Rejected: the registry and pipeline would branch on which method a definition provides, and every consumer would carry both shapes. One union keeps a single dispatch path.

**Change only `ToolDefinition` and leave `StageHandler` async.** Rejected for the first cut only if the stage interface lives in a package that cannot take the dependency direction; otherwise the two contracts should move together, because the same 29 suppressions carry the same reason.

## Acceptance criteria

- A deterministic tool and a deterministic stage compile without `async`; an async tool and stage compile unchanged.
- The pipeline catches a synchronous throw and an asynchronous rejection through the same error path, with the same error code and report.
- The 43 `require-await` suppressions named in [the patent suppression budget](../../../../docs/code-review/12-patent-r2/07-suppression-budget.md) are gone; `lint.patent-require-await` becomes 15, the count of the remaining non-tool contracts.
- `pnpm run test:snapshot -t patent` passes with no expected-output change; tool schemas, rendered results, and session events are identical.
- The TypeScript and Python SDK expected outputs match after the projection update.

## Risks

- **Synchronous throws change timing.** A caller that relied on a rejected promise being observed on a later tick now sees the throw inside the `await` expression. The executor awaits the union, so the observable path stays a rejection, but a caller that inspects the raw return value without awaiting would see a throw. The contract should state that callers must await.
- **Type inference widens.** A union return can make `Awaited<ReturnType<...>>` necessary in generic helpers. The staged type-level cases should catch the affected helpers before the suppression removal.
- **SDK surface.** `ToolDefinition` is a published package type. Widening a return type is source-compatible for implementers and callers that await, but it is an externally perceptible type change and needs an upgrade-guide entry if the SDK re-exports the interface.
- **Partial migration.** Leaving `StageHandler` on the old contract keeps 29 suppressions and makes the budget rule harder to read. The proposal treats both interfaces as one decision.
