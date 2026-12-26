/**
 * 成文/验收工具的路径基准入口：实现在 `patent-core`，各专利工具共用同一份解析。
 *
 * 桌面应用里 `process.cwd()` 是启动目录，不是会话工作区；相对案号、输出目录与
 * docx 路径必须按会话目录解析，才能落在案卷内。
 * @module @deepseek-ai/dsh-patent-filing/cwd
 */

export { callCwd, toolCwdResolver, type ToolCwdResolver } from '@deepseek-ai/dsh-patent-core-host'
