# document-deliver 修复批次建议

本建议覆盖 2026-12-23 对 `document-deliver` 当前切片确认的 F-DOC-030。当前只读，没有生产补丁。

## B8：交付登记跟随当前工作目录

覆盖 F-DOC-030。相对交付物、brief 与 ack 路径统一通过工作目录服务解析，捕获一次调用内一致的 current cwd；没有该服务的旧组合才回退原始 header。测试切换子目录与旧根同名干扰文件。批准语句：`批准 B8`。

该批只改变相对路径基准，绝对路径与已确认的文件身份规则保持不变；其余 checks.ts 审计完成后再决定是否形成独立批次。

## B9：锚点检查区分真实链接与展示文本

覆盖 F-DOC-031。HTML 只从可见正文收集 heading/id/name 并检查 quote-aware 链接属性，跳过注释、脚本和代码示例；Markdown 跳过 fenced 与 inline code。支持单/双/无引号 HTML 属性并保持 slug 规则。批准语句：`批准 B9`。

## B10：字数预算使用统一 Unicode 计数

覆盖 F-DOC-032。HTML 解码后与 Markdown/DOCX 共用一种明确计数 helper，避免 UTF-16 `.length` 把 emoji 算两字；同步工具说明与详情数值。批准语句：`批准 B10`。
