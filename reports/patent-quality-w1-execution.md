# Wave 1 执行记录

> 依据 `reports/patent-quality-review-2026-12-08.md` §5 与台账「W7 Wave 重排」。
> 分支 `audit/patent-quality`。三个 PR 串行，每个 PR 内逐项验证。

## PR A：法律规则与依据（W1-05/06/07/09/13/14/15）

| 项 | 处置 | 验证 |
|---|---|---|
| W1-05 | 4 条规则补 `legalBasis`（practice-note 口径）；`verify-patent-rule-citations` 增加「缺 legalBasis 即失败」 | `verify-patent-rule-citations`、patent-rule 用例 |
| W1-06 | `CON-COMP-0104` 由「必须出现审查指南」改为「讨论指南须给可核验章节号」；更新 override 理由 | rule 用例：缺章节号命中、有章节号不命中 |
| W1-07 | `structural_analysis` 的字面关键词（非正则）纳入同义词展开，使 46 组资产生效 | 新用例：`新颖性` 要求被 `新创性` 满足；正则 pattern 不展开 |
| W1-09 | 证据检查依据改 `第四部分第三章4.3.1、4.3.2、4.3.3`；claim-lint 补细则第二十五条 | 断言 provision 文本 |
| W1-13 | 制备/制造/合成方法主题不再命中疾病治疗方法正则 | spec-chemical 用例 |
| W1-14 | 权项特征抽取从独立权利要求「其特征在于，包括：」列表取名词；补 `draftClaims()` → `validateSpecification` 链路用例 | validate-specification 用例 |
| W1-15 | 答复正文缺「修改后权利要求」段：无修改表述→不适用；有修改表述→不判定（fail-closed）；两条报告者显式声明不进入 A33 判定 | amendment-basis 用例 + legal-gaps 用例 |

## PR B：门禁语义与恢复身份（W1-08/10/11/12/18/20 完成；W1-19/21 于 2026-12-09 按裁决实现）

| 项 | 处置 | 验证 |
|---|---|---|
| W1-08 | block 级未评估使 `legal_gaps_passed=false`；报告头区分「未通过」与「未评估」 | legal-gaps 用例 |
| W1-10 | 写盘/复核净距同源 | 见台账 W4R2-S2-02 |
| W1-11 | needs-review 聚合门禁按 warn/阻断 | 见台账 W4R2-S3-02 |
| W1-12 | 隐式锚点被遮挡判定 | 见台账 W5-S2-03 |
| W1-18 | 检查点恢复校验 `graphId`；命名带图身份 | core/tools/workflow 用例 |
| W1-19 | 2026-12-09 按裁决实现（`reports/patent-quality-w1-decisions.md`）：移除 recap 工具，含审批门的 manifest 改走 `patent_workflow_run`；新增 `resumePaused` 无放行续跑，恢复后审批门重新询问 | `patent-workflow-run` 用例：`resumePaused` 与 `approveStageIds`/`artifacts` 互斥、续跑重新询问审批门（`packages/patent/patent-tools/tests/patent-workflow-run.spec.ts`） |
| W1-20 | `figureApprovalIssuer` 无密钥时拒绝而非不验签 | 见台账 W6-S5-01 |
| W1-21 | 2026-12-09 按裁决实现（`reports/patent-quality-w1-decisions.md`）：`patent-teams` 默认状态目录改为 `DSH_HOME/patent-teams`，不再默认落在 workspace 的 `.patent-teams`；`stateRootOf` 支持绝对路径，旧目录只做检测与迁移提示 | `patent-teams` 用例：默认目录为 `join(resolveDshHome(), 'patent-teams')`、旧工作区 `.patent-teams` 报迁移提示（`packages/patent/patent-teams/tests/index.spec.ts`、`tool-contract.spec.ts`） |

## PR C：数据与依赖（W1-01/02/03/04/16/17/22/23/24/26）

| 项 | 处置 | 验证 |
|---|---|---|
| W1-01 | 摘要附图号/`patentType` camelCase 与 snake_case 同读 | core 用例 |
| W1-02 | PatSnap 缺失号不再整批报同一错误 | data 用例 |
| W1-03 | CNIPR 页面文本缺失产 `error` 条目而非零记录成功 | data 用例 |
| W1-04 | `ClaimRefIssue` 补 `reference-range` | 工具用例 |
| W1-16 | 续跑：新 `input` 与旧上游产出不一致时拒绝 | workflow 用例 |
| W1-17 | `prior_art` 回退清理不再永久丢失 | core 用例 |
| W1-22 | 无金额时 `applied` 不为 true | fees 用例 |
| W1-23 | `dsh-util-values` 进 `dependencies` | hygiene |
| W1-24 | URL 仅允许 http/https、阻断私网 | 工具用例 |
| W1-26 | 类型过滤排除项不再算确定零 | fees 用例 |

W1-25 交持久化门禁 owner，不随本域 PR。

## 进度与落点

- **PR A（法律规则与依据）**：W1-05/06/07/09/13/14/15 全部完成，提交主题
  `fix(patent): repair the Wave 1 legal rules and their bases`。
- **PR B（门禁语义与恢复身份）**：W1-08/10/11/12/18/20 完成；W1-19、W1-21 于 2026-12-09 按
  `reports/patent-quality-w1-decisions.md` 的裁决实现（移除 recap 工具并新增 `resumePaused`
  续跑；团队状态目录默认移至 `DSH_HOME/patent-teams`）。
- **PR C（数据与依赖）**：W1-01/02/03/04/16/17/22/23/24/26 全部完成。摘要附图号与
  `patent_type` 兼容生产方的 snake_case 键；PatSnap 缺 `data`、CNIPR 缺页面文本按通道/条目
  错误报出；区间引用缺陷进入 `ClaimRefIssue`；续跑材料与恢复点不一致时拒绝；回退清理恢复
  调用方同名输入；无减缴金额不再报 `applied`；类型过滤造成的零不再当确定零；`paper_download`
  只取 http/https、拒绝私网与逐跳复核重定向；`dsh-util-values` 移入运行时依赖。

## 收口计数

| 状态 | 项 |
|---|---|
| 已修复 | W1-01～W1-18、W1-20、W1-22～W1-24、W1-26，共 23 项 |
| 已修复（2026-12-09） | W1-19（移除 recap 工具 + 新增无放行续跑）、W1-21（状态目录默认移出 workspace），共 2 项，见 `reports/patent-quality-w1-decisions.md` |
| 域外交接 | W1-25（持久化记录同 `previous` 分叉，交合并 owner） |

三个提交的主题：

- `fix(patent): repair the Wave 1 legal rules and their bases`（PR A）
- `fix(patent): close the Wave 1 gate and recovery holes`（PR B）
- `fix(patent): close the Wave 1 data, resume and download gaps`（PR C）

验证口径：`packages/patent` 全量 9,469 用例通过；专利域逐文件覆盖率 100%；
typecheck / lint / duplication / test:docs / `verify-patent-rule-citations` /
`verify-repository-references` / `verify-tech-debt-counters` /
`verify-no-unknown-casts` / `verify-no-nested-ternary` /
`verify-translation-pairing` / `hygiene` 通过。
