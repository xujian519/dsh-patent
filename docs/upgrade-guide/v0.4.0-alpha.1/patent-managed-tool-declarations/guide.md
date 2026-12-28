---
kind: upgrade-guide
description: "Patent tool owners declare managed admission through registerManagedToolDeclaration instead of the removed registerManagedTool helpers."
---

# Patent tool admission uses owner declarations

English | [中文](guide.zh.md)

## Change

`PatentCasePolicyService` replaces `registerManagedTool(name)`, `registerManagedCoordinationTool(name)`, and `registerManagedPureComputeTool(name)` with `registerManagedToolDeclaration(declaration)` and `readManagedToolDeclarations()`. A declaration names the owner and one closed category — `pure-compute`, `read-only`, `managed-write`, `coordination`, or `explicit-deny` — together with case access, the base revision mode, and either a request parser or a denial reason.

In a bound Session, declared read-only and pure-compute tools run without a case scope; declared managed-write tools parse a managed operation and enforce its scope; declared explicit-deny tools fail with `TOOL_NOT_ADAPTED` and the declared reason; undeclared tools keep failing closed. The shipped patent preset now places the tool-only patent rows inside the patent isolate group so they can register declarations with that group's `patentCasePolicy`. The checked-in matrix `packages/patent/patent-case-policy/tests/fixtures/managed-tool-matrix.json` records every patent main-profile tool and is compared with live registration.

## Migration

1. Replace each removed helper call with `registerManagedToolDeclaration` inside a `patentCasePolicy` injection effect, so the declaration follows the owning plugin's lifetime:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type {} from '@deepseek-ai/dsh-patent-case-policy'

   declare const ctx: Context

   ctx.inject(['patentCasePolicy'], (scope) => {
     scope.effect(() => scope.patentCasePolicy.registerManagedToolDeclaration({
       name: 'verify_patent_figure',
       owner: 'patent-tools',
       category: 'managed-write',
       caseAccess: 'write',
       resourceDomain: 'patent.figure.workbench',
       baseRevisionMode: 'current-head',
       parseRequest: () => ({
         kind: 'managed-operation',
         action: 'figure.verify',
         targetDomainType: 'patent.figure.workbench',
       }),
     }), 'patent-tools: verify_patent_figure')
   })
   ```

2. Declare pure deterministic, read-only retrieval, and coordination tools with their matching category and no parser. Read-only tools that call external providers may return a `case-restriction` request from `parseRequest` to evaluate active case restrictions. Tools that still bypass case storage declare `explicit-deny` with a concrete `denyReason`.
3. Keep each tool registration and its declaration in one plugin scope. Run `pnpm run verify-plugin-entry-exports`, `pnpm run typecheck`, and the managed-tool matrix test, then confirm the declaration appears in `readManagedToolDeclarations()`.
