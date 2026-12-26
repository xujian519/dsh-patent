/**
 * 会话目录解析器的包内入口：实现在 `patent-core`，所有专利工具共用同一份代码。
 *
 * 工具把相对路径解析成案卷文件，必须与 `read` / `write` / `bash` 使用同一目录；
 * 桌面应用的 `process.cwd()` 是启动目录而不是会话工作区。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/cwd
 */

export { callCwd, toolCwdResolver, type ToolCwdResolver } from '@deepseek-ai/dsh-patent-core-host'
