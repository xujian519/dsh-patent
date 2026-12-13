# Agent Note：持久化专利记录接受 Unicode id

Status: implemented

[English](2026-12-13-patent-durable-ids-unicode.md) | 中文

## 问题

`JsonFileStore` 为每条记录写一个 `<id>.json`，并用 ASCII 白名单校验 id。工作流运行 id 是 `<案卷目录名>__<manifest id>`，而工作台的案卷目录名是 `<案号>_<名称>` 形式的中文。任何中文案卷都会让 `saveRun` 抛 `Invalid runId … only [A-Za-z0-9._-] allowed`，运行 JSON 从未写盘，`resumePaused` / `approveStageIds` 没有可加载的恢复点。失败被吞成 `persistWarning`，工具却仍打印 JSON 路径，损失很容易被忽略。`listIds` 使用同一白名单，也会隐藏这类记录。

## 决定

`SAFE_ID_PATTERN` 接受任意 Unicode 字母或数字，以及组合标记、点、下划线与连字符；id 不得以点或组合标记开头。这里守的是路径注入而不是 ASCII：路径分隔符、`..` 与隐藏文件名仍被拒绝，文件系统本身承载 Unicode 名。ASCII id 行为不变。运行 id 保持可读的案卷目录名，既有记录与会话事件里的 `runId` 拼写不变。

## 考虑过的替代方案

**清洗或哈希运行 id。** 能避开 Unicode 名，但会改变每个非 ASCII 运行键，记录文件名不再可读，还需要迁移既有记录。

**要求案卷目录使用 ASCII。** 工作台的命名约定属于产品；会话已在其它地方使用案卷目录路径。

## 后果

中文案卷可以持久化并列出工作流运行记录，暂停的运行可以续跑。`listIds` 返回与写入相同的拼写。其余的路径注入检查不变，由既有反例与中文 id 往返用例覆盖。
