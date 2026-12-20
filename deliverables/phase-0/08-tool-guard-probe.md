# 通用工具执行保护探针

日期：2026-12-20
分支：codex/patent-case-protocol
脚本：deliverables/phase-0/tool-guard-probe/probe.ts
原始结果：deliverables/phase-0/tool-guard-probe/latest-result.json

## 验证方式

探针使用真实 ToolRuntime、NativeToolRegistry 和 tools/pre-execute，注册两个虚构工具：write 模拟通用文件写入，web_fetch 模拟网络调用。策略监听器只读取工具名和已解析参数，不修改参数；工具主体记录自己是否实际执行。

执行命令：

~~~text
pnpm exec tsx deliverables/phase-0/tool-guard-probe/probe.ts
~~~

## 实测结果

| 调用 | 工具主体是否执行 | 结果 |
|---|---|---|
| 写 _patent-case/packages/... | 否 | 在进入工具前被拒绝 |
| 写 04-撰写/说明书.md | 是 | 被标记为 external-change 后放行 |
| 携带案件材料的外部网络调用 | 否 | 在进入工具前被拒绝 |
| 清洁网络调用 | 是 | 正常执行 |

实际执行列表只包含日常文件写入和清洁网络调用，证明策略拒绝发生在工具主体之前，而不是事后检查。

## 结论

- tools/pre-execute 能读取工具名、调用者和已解析参数，适合在通用文件或网络工具执行前应用案件策略。
- 同一机制可以阻止普通 write、edit 等工具直接修改公共案件包内部数据。
- 普通文件工具修改日常可读文件的动作可以被策略识别并标为外部变更，而不是公共提交。
- 携带受管材料的网络调用可以在真正发出前关闭；清洁会话不因存在专利模式而一律被禁止。

## 当前边界

- 探针用布尔参数模拟“携带案件材料”。真实实现不能依靠模型自报该值，必须从会话记录、附件引用、工具输入和案件操作上下文确定材料归属与限制代次。
- 探针没有写真实文件或发送网络请求；拒绝结果来自工具主体执行计数为 0。
- 真实工具适配仍需 patent-case-tools 在每个调用中提供不可伪造的调用者、案件、项目、操作、输入版本和限制上下文。
- 直接调用工具实现或绕过 ToolRuntime 的网络客户端不在本执行点保护范围，正式模式必须禁止这类入口或让它们也取得同一上下文后再调用。
