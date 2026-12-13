# Agent Note：专利工具按会话工作目录解析相对路径

Status: implemented

[English](2026-12-13-patent-tools-session-directory.md) | 中文

## 问题

打包后的桌面应用在 profile 目录启动运行时，`process.cwd()` 并不是会话实际编辑的工作区。专利工具此前按这个进程目录解析相对案号、输出目录、产物与附图路径。一次撰写运行因此把申请文件 DOCX、附图与工作流运行记录写到 `~/.dsh/profiles/<profile>/` 下，再人工把 DOCX 复制回案卷；`matter_log_append` 用相对案卷目录时以 `ENOENT` 失败，`verify_patent_filing` 找不到刚写出的文件。附图工具把案卷根解析到 `sandboxPolicy.workspaceRoot`，而在桌面应用里那是 profile，不是专利工作根。

## 决定

每个模型可见的专利工具与 `read`、`write` 使用同一路径基准：显式 `cwd`（输出用 `outputDir`）优先；否则取调用会话的工作目录（`workingDirectory` 服务），再退会话头 cwd；没有 Agent 的库调用才用 `process.cwd()`。组合根构造一次解析器并传给各工具；工具体调用 `callCwd`，不再直接读 `process.cwd()`。

附图工具的 `caseWorkRoot` 现在只取 `Config.workbenchCaseRoot`，不再回退 `sandboxPolicy.workspaceRoot`（打包部署里那是应用 profile）。案卷查找允许裸案号唯一命中工作台的 `<案号>_<名称>` 目录；两个以上命中仍按无法解析处理。交付门禁把两种写法归一化为前导案号。

## 考虑过的替代方案

**要求每个部署都配置 `workbenchCaseRoot`。** 它只修好已配置的部署；未配置时仍写到进程目录，而桌面应用没有配置它。

**让桌面宿主按会话切换进程目录。** 并发会话的工作区不同，而一个进程只有一个当前目录。

**保留附图工具的 `workspaceRoot` 回退。** 打包应用里那是 profile，不是专利工作根；这个回退本身就是被报告的缺陷。

## 后果

相对路径落在会话正在编辑的案卷内，显式 `outputDir` 或 `workbenchCaseRoot` 仍然优先；没有 Agent 的调用保留旧的进程目录行为。旧落点可能被脚本或报告读取，因此该变化随升级指南发布。`verify_deliverable` 本来就这样解析，其余工具现在与它一致。
