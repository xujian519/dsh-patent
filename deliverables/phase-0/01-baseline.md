# 基线冻结

日期：2026-12-20

| 对象 | 标识 | 工作树状态 |
|---|---|---|
| 实施方案代码基线 | 2026-12-20 主线基线（完整标识见外部归档 revisions.txt） | 公共案件包尚不存在；专利制图工作台已在主线 |
| 当前实现分支 | codex/patent-case-protocol，基于上述基线 | 阶段 0 证据和先行纯协议包 `packages/patent/patent-case`；尚未接入存储或受管写入 |
| 专利撰写暂停分支 | codex/patent-writing-studio 的新 Tip | 当前工作区干净，领先共同基线 52 个提交、落后主线 31 个提交；不能整体合并或直接变基 |

阶段 0 开始时，撰写工作树中的 42 个已跟踪文件修改和 21 个未跟踪文件已做只读副本保存；这些内容后来已在源分支提交为更新 Tip，但旧归档仍保留：

- 已跟踪差异补丁：仓库外本机归档 archive/patent-writing-studio-20261220/tracked.patch
- 补丁 SHA-256：5cdf653e4f04161bc686f9015236a9a85c7ab55b2d78df238cd3bff8262c98fa
- 原始 status：仓库外本机归档 archive/patent-writing-studio-20261220/status.txt
- 未跟踪文件副本：仓库外本机归档 archive/patent-writing-studio-20261220/untracked/
- 校验清单：仓库外本机归档 archive/patent-writing-studio-20261220/checksums.txt

归档只保存当时内容，不表示其中的实现已经审阅通过。当前迁移归属以 deliverables/phase-0/writing-branch-signoff.json 为准；恢复或迁移前仍按阶段 4 逐项确认。
