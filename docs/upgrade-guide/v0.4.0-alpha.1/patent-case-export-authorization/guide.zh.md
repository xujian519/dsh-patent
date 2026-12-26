---
kind: upgrade-guide
description: "专利申请案件包与交换导出现在要求 `export` 访问能力，并拒绝配置的 `exportRoots` 之外或 `_patent-case` 目录树内的目标。"
---

# 专利案件导出现在要求 `export` 能力并须落在导出根内

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-case` 中的 `ctx.patentCase.exportCasePackage(workspaceRoot, matterId, destinationDirectory)` 与 `ctx.patentCase.exportCaseExchange(exchangeRoot, destinationDirectory)` 原先只请求 `read` 能力，并可写入调用方给出的任意可写目标；现在改为通过 `registerAccessAuthorizer` 请求新的 `export` 能力，并要求解析后的物理目标位于 `Config.exportRoots` 内。

`CaseAccessCapability` 现为 `'read' | 'write' | 'export'`。此前为导出调用放行 `read` 的非所有者远端调用者现在会收到 `AUTHORIZATION_DENIED`；需为获授权案件或工作目录显式放行 `export`。所有者与本机调用者保留已配置访问，但导出有意指向 `Config.workspaces` 之外的父目录时，必须更新 `Config.exportRoots`。

`Config.exportRoots` 是新增的校验型插件配置字段，列出可接收备份与交换副本的父目录；省略或为空时默认使用解析后的 `Config.workspaces`。每个目标都按物理路径核对，因此符号链接逃逸会被拒绝；既有目录、任何已配置 `_patent-case` 目录树内的目标以及导出根之外的目标都会在创建目录前失败。若确实需要导出到其他目录，调用方必须在配置中声明该父目录。

## 迁移

1. 在使用 `registerAccessAuthorizer` 的宿主代码中，把 `request.capability === 'export'` 与 `read`、`write` 分开判断，并只允许确可复制完整案件内容的调用者通过。`exportCasePackage` 会传入案件的工作目录与 Matter；`exportCaseExchange` 两者都传 `null`，因为交换目录不标识任何工作目录或 Matter，因此交换导出按调用者主体放行：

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

2. 对每个位于 `Config.workspaces` 之外的导出目标，在 `patent-case` 插件配置的 `exportRoots` 中加入其父目录：

   ```yaml
   - id: patent-case
     name: '@deepseek-ai/dsh-patent-case'
     config:
       workspaces: !!js "process.env.DSH_PATENT_CASE_WORKSPACE ? [process.env.DSH_PATENT_CASE_WORKSPACE] : []"
       exportRoots:
         - /path/to/authorized-export-parent
   ```

3. 每次导出都选择导出根内尚不存在的新目录，且不要位于 `_patent-case` 下；既有目录仍会以 `WORKSPACE_CONFLICT` 失败。
4. 运行 `pnpm run typecheck`，再分别以受影响非所有者调用者和所有者身份调用两个导出入口：获授权目标成功，导出根之外的目标以 `AUTHORIZATION_DENIED` 失败。
