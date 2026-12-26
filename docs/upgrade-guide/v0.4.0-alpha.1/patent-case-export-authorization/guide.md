---
kind: upgrade-guide
description: "Patent-case package and exchange exports now require the `export` access capability and refuse destinations outside configured `exportRoots` or inside `_patent-case` trees."
---

# Patent-case exports require the `export` capability and an authorized destination

English | [中文](guide.zh.md)

## Change

`ctx.patentCase.exportCasePackage(workspaceRoot, matterId, destinationDirectory)` and `ctx.patentCase.exportCaseExchange(exchangeRoot, destinationDirectory)` in `@deepseek-ai/dsh-patent-case` previously requested only the `read` capability and wrote to any writable destination the caller supplied. They now request the new `export` capability through `registerAccessAuthorizer` and require the resolved physical destination to stay inside `Config.exportRoots`.

`CaseAccessCapability` is now `'read' | 'write' | 'export'`. Non-owner remote callers whose authorizers allowed `read` for export calls now fail with `AUTHORIZATION_DENIED`; grant `export` explicitly for the authorized cases or workspaces. Owners and local callers keep configured access but must update `Config.exportRoots` when exports intentionally target a parent directory outside `Config.workspaces`.

`Config.exportRoots` is a new validated plugin configuration field listing parent directories that may receive backups and exchange copies. When it is omitted or empty it defaults to the resolved `Config.workspaces`; every destination is checked by its physical path, so symbolic-link escapes are refused. Existing directories, destinations inside any configured `_patent-case` tree, and destinations outside all export roots fail without creating a directory. Callers that deliberately export to another directory must declare that parent in configuration.

## Migration

1. In host code that calls `registerAccessAuthorizer`, treat `request.capability === 'export'` separately from `read` and `write`, and allow it only for callers that may copy full case contents. `exportCasePackage` sends the case `workspaceRoot` and `matterId`; `exportCaseExchange` sends both as `null` because the exchange directory identifies no workspace or Matter, so authorize exchange exports by principal:

   ```ts
   import type { CaseAccessAuthorizer } from '@deepseek-ai/dsh-patent-case'

   declare const patentCase: {
     registerAccessAuthorizer(authorizer: CaseAccessAuthorizer): () => void
   }
   declare function mayUseCase(principal: unknown, workspaceRoot: string | null, matterId: string | null, capability: 'read' | 'write'): boolean
   declare function mayExportExchange(principal: unknown): boolean
   declare function mayExportCase(principal: unknown, workspaceRoot: string, matterId: string): boolean

   patentCase.registerAccessAuthorizer((request) => {
     if (request.capability !== 'export') {
       return mayUseCase(request.principal, request.workspaceRoot, request.matterId, request.capability)
     }
     if (request.matterId === null && request.workspaceRoot === null) {
       return mayExportExchange(request.principal)
     }
     if (request.matterId === null || request.workspaceRoot === null) return false
     return mayExportCase(request.principal, request.workspaceRoot, request.matterId)
   })
   ```

2. For each export destination outside `Config.workspaces`, add its parent directory to the `patent-case` plugin configuration under `exportRoots`:

   ```yaml
   - id: patent-case
     name: '@deepseek-ai/dsh-patent-case'
     config:
       workspaces: !!js "process.env.DSH_PATENT_CASE_WORKSPACE ? [process.env.DSH_PATENT_CASE_WORKSPACE] : []"
       exportRoots:
         - /path/to/authorized-export-parent
   ```

3. Choose a new non-existing directory inside an export root for each export, and never under `_patent-case`; existing directories continue to fail with `WORKSPACE_CONFLICT`.
4. Run `pnpm run typecheck`, then call both export entry points as the affected non-owner caller and as the owner: authorized destinations succeed and outside destinations fail with `AUTHORIZATION_DENIED`.
