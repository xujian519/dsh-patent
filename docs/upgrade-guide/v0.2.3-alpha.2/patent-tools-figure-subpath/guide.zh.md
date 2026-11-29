---
kind: upgrade-guide
description: "专利附图引擎从 patent-tools 根入口迁到 @deepseek-ai/dsh-patent-tools/figure 子路径。"
---

# 专利附图引擎迁到 `./figure` 子路径

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-patent-tools` 的根入口不再转发附图引擎。44 个值导出（FreeCAD、Graphviz、Inkscape 与 viz WASM 的渲染器和探测器；附图索引存储；渲染检查；跨图一致性与覆盖检查；章节源展开；两步分析引擎）与 45 个类型导出现在位于 `@deepseek-ai/dsh-patent-tools/figure`。

根入口保留 Cordis 插件、模型可见的工具工厂与工作流原子。非附图符号的导入不变。受影响的库消费方是那些从 `@deepseek-ai/dsh-patent-tools` 导入附图渲染器、检查器、索引存储或其类型的代码。

## 迁移

1. 把每个附图导入改为子路径。例如：

   ```ts ignore-check
   // before
   import { checkFigureRendering, pickRenderer } from '@deepseek-ai/dsh-patent-tools'
   ```

   ```ts
   // after
   import { checkFigureRendering, pickRenderer } from '@deepseek-ai/dsh-patent-tools/figure'
   ```

2. 工具工厂（如 `createGeneratePatentFigureTool`）仍留在根入口；它们是模型可见工具，不属于引擎。
3. 用子路径导入并调用一个引擎函数，确认旧根入口导入已不可解析：

   ```sh
   node --input-type=module -e "import('@deepseek-ai/dsh-patent-tools/figure').then(m => console.log(typeof m.checkFigureRendering))"
   ```

   命令输出 `function`。仍从根入口导入附图符号的构建会以导出错误失败。
