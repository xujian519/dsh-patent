# 撰写分支检查点

日期：2026-12-20

来源分支：codex/patent-writing-studio
来源 HEAD：阶段 0 开始时的撰写分支检查点（当时仍有未提交修改；完整标识见外部归档 revisions.txt）
来源工作树：另建的 codex/patent-writing-studio 工作树

## 保存范围

- 42 个已跟踪文件的完整二进制差异。
- 21 个未跟踪文件的原始字节。
- 原始工作树逐个路径的状态清单。
- 补丁和每个未跟踪文件的 SHA-256 清单。

保存位置：仓库外本机归档 archive/patent-writing-studio-20261220/

## 当前状态

这些原始未提交修改后来已经提交到 codex/patent-writing-studio 的更新 Tip，该分支工作树现在干净。归档不再代表当前未提交状态，只保留当时可恢复的字节证据。当前每个源码文件和 ADR 的迁移决定见 deliverables/phase-0/writing-branch-signoff.json。

## 后续处理

这份检查点是恢复来源，不是可合入实现。当前归类结果仍按以下方向执行：

- 文稿、材料阅读、恢复和用户界面能力。
- 授权、模型输入和会话安全规则。
- 依赖旧 SQLite、案件索引、长期写锁或直接发布的实现。
- 未完成或只适用于旧设计的改动。

迁移目标分支必须从阶段 4 当时的 master 建立。不得把该检查点整体应用到 codex/patent-case-protocol 或主线。
