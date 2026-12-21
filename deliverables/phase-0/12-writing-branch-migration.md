# 撰写分支逐文件迁移签收

日期：2026-12-20
分支：codex/patent-case-protocol
源分支：codex/patent-writing-studio
脚本：deliverables/phase-0/signoff-writing-branch.py
结果：deliverables/phase-0/writing-branch-signoff.json

## 方法

脚本直接读取 codex/patent-writing-studio 的分支树，不依赖另一工作树的绝对路径。范围包括 patent-writing 宿主源码、ui-patent-writing 客户端源码以及 ADR-010 至 ADR-016。每个文件必须映射到迁移动作、阶段和理由；出现未分类文件时返回非零退出码。

原阶段 0 归档检查点仍然保留，用于证明当时的未提交内容已被保存。撰写分支现已提交为更新 Tip 且工作树干净，旧归档不再代表当前未提交状态。

执行：

~~~text
python3 deliverables/phase-0/signoff-writing-branch.py > deliverables/phase-0/writing-branch-signoff.json
~~~

## 覆盖结果

| 范围 | 数量 |
|---|---:|
| 撰写宿主源码 | 19 |
| 撰写客户端源码 | 32 |
| ADR-010 至 ADR-016 | 7 |
| 合计 | 58 |
| 未分类 | 0 |

| 迁移动作 | 数量 |
|---|---:|
| do-not-migrate | 2 |
| extract-to-patent-case | 1 |
| keep-adapt-contract | 9 |
| keep-domain | 1 |
| keep-ui | 21 |
| replace-with-patent-case | 4 |
| retain-adjust | 1 |
| retain-rewrite | 1 |
| 重写 | 11 |
| split | 3 |
| split-supersede | 1 |
| supersede | 2 |
| supersede-retain | 1 |

## 主要决定

- Authorization 逐次授权、撤销和拒绝测试保留；路径、主体和设备登记改由 patent-case 管理。
- case-identification、长期写者锁、文件系统准入和旧路径工具由 patent-case 对应能力替代。
- workspace.sqlite、当前指针、现场文件版本表和旧 path.ts 不迁入正式格式或产品实现。
- DocumentManager 不再拥有数据库、目标文件发布和版本事务；保留文稿语义并改接公共候选、提交和恢复。
- 文稿分析、材料有界读取、恢复稿隔离、模型请求装配与清洁会话等专业能力保留，但输入、身份、限制和结果改接公共接口。
- 模型限制和代次迁入 patent-case；任务清单、清洁会话、请求装配和执行守卫留在模型运行层。
- 32 个客户端文件全部有去向：纯界面和交互保留，控制器、状态、冲突协调、材料读取层按新 Remote 和公共版本模型重写或适配。
- ADR-010 的授权原则保留并调整归属；ADR-011、ADR-013 至 ADR-015 的目录身份、SQLite 权威、长期写者和文件系统模型由 V0.3 替代；ADR-016 拆分为公共限制和模型运行守卫。

## 后续约束

- 迁移在专利案件格式、接口和测试基线冻结后，从当时主线建立新分支进行。
- 不整体合并或直接变基旧分支。
- 允许复制领域模式和纯辅助代码，但不得复制 case-index.json、workspace.sqlite、长期写者锁或旧案件根解析。
- 每个保留或重写模块必须带原测试意图；部分旧测试需要改接口，不能为了通过旧断言而保留两套权威。
- UI 文件可以保留布局和交互，但其控制器、缓存键和冲突协调必须以稳定 Matter、Resource、Revision、Candidate 和 Operation 标识工作。
