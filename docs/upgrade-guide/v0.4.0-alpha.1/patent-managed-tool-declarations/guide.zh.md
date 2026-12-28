---
kind: upgrade-guide
description: "专利工具所有者改用 registerManagedToolDeclaration 声明受管准入，旧的 registerManagedTool 辅助方法已移除。"
---

# 专利工具准入改用所有者声明

[English](guide.md) | 中文

## 变更

`PatentCasePolicyService` 以 `registerManagedToolDeclaration(declaration)` 与 `readManagedToolDeclarations()` 取代 `registerManagedTool(name)`、`registerManagedCoordinationTool(name)` 与 `registerManagedPureComputeTool(name)`。每条声明记录所有者与一个闭合类别——`pure-compute`、`read-only`、`managed-write`、`coordination` 或 `explicit-deny`——并声明案件访问、基准模式，以及请求解析函数或拒绝原因。

绑定会话中，已声明的只读与纯计算工具无需案件作用域即可运行；已声明的受管写工具解析受管操作并强制其作用域；明确拒绝的工具以 `TOOL_NOT_ADAPTED` 与声明原因失败；未声明工具继续失败关闭。随包专利 preset 现将仅注册工具的专利行放入专利隔离组，使它们能够向该组的 `patentCasePolicy` 注册声明。已提交矩阵 `packages/patent/patent-case-policy/tests/fixtures/managed-tool-matrix.json` 记录专利主 profile 的每个工具，并与在线注册结果比对。

## 迁移

1. 在 `patentCasePolicy` 注入副作用中用 `registerManagedToolDeclaration` 替换已移除的辅助方法，使声明随所属插件生命周期安装与撤销：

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

2. 纯确定性、只读检索与编排工具声明对应类别且不提供解析器。会调用外部提供方的只读工具可在 `parseRequest` 中返回 `case-restriction` 请求，以评估当前案件限制。仍会绕过案件存储的工具声明为 `explicit-deny` 并给出具体 `denyReason`。
3. 将工具注册与其声明放在同一插件作用域。运行 `pnpm run verify-plugin-entry-exports`、`pnpm run typecheck` 与受管工具矩阵测试，再确认声明出现在 `readManagedToolDeclarations()` 中。
