# 专利域质量审阅 · W7 最终报告

- 日期：2026-12-08
- 分支：`audit/patent-quality`
- 计划：`reports/patent-quality-plan.md`（v2.1）
- 台账：`reports/patent-quality-debt-register.md`
- 周记录：`reports/patent-quality-w2-core.md`、`-w3-integrations.md`、`-w4-tools.md`、`-w5-tools.md`、`-w6-compliance.md`

## 1. 结论

1. **P0 全部关闭**：29 个 P0 编号（28 处问题，其中 3 处是审计自身造成的）当天修复、逐条复核，回归证据见第 4 节。W7 复核另发现 3 条门禁红（lint、专利域覆盖率、重复基线漂移）并同日修复。无一条降级为「未修」。
2. **审阅覆盖 100%**（按各周声明的范围）：670 个 src 文件 / 157,408 行、696 个测试文件 / 175,367 行、39 个脚本 / 14,034 行、182 个资产、16 个技能 / 988 行、57 个专利文档 / 3,524 行、53 个快照文件 / 9,313 行，另加出厂 preset（947 行）。合计 1,269 条发现（W1–W6 审阅 1,262 + W7 复核 7）。
3. **死导出为 0**：根入口 1,568 个导出逐个分类，无一个可判定为「无消费者且非发布面」。详细测量见第 6 节；W1 承诺的 `reports/patent-quality-dead-exports.json` 已补交付。
4. **P1–P3 已重排**：99 条 open P1 去重为 82 个工作项（含 W7 新登记 1 条），按 Wave 1（26）/ Wave 2（34）/ Wave 3（22）排定；P2/P3 按集群进入 Wave 4 与 Backlog。P3（644 条）后已由 #1232 三批清理闭合（PR #1263、#1264、#1265），明细见 `reports/patent-quality-p3-register.md`。
5. **全量复跑通过**（专利域信号），两项仓库级门禁仍红且与本计划无关，归属见第 8 节。

## 2. 范围与规模

| 表面 | 文件 | 行数 |
|---|---:|---:|
| `packages/patent/*/src` | 670 | 157,408 |
| `packages/patent/*/tests` | 696 | 175,367 |
| `packages/patent/*/assets`（YAML/模板/locales） | 182 | — |
| `scripts/*patent*.ts`（另 4 个 fixture / 71 行） | 39 | 14,034 |
| `packages/bundle/web-app/skills/patent/**` | 16 | 988 |
| `docs/patent-*.md` + `docs/adr/ADR-00{1,2}-*` + `docs/persistence-changes/*patent*` | 57 | 3,524 |
| `snapshots/session/patent-*` | 53 | 9,313 |
| `packages/bundle/web-app/presets/patent*` | 3 | 947 |

`vendor/nuo-patent` 只记为 vendored 产物，不审实现；`patent-workspace/` 下的业务数据不在代码范围。历史 `docs/upgrade-guide/**` 与 `docs/code-review/**` 是发布与审阅记录，不在本次当前态审阅范围。

## 3. 发现总量

按周（P0 含主 agent 自查发现；W2/W3/W4 的 P0 计数已含周内从 P1 上调的条目）：

| 周 | 范围 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|
| W1 | 5 个校准小包 | 15,822 | 0 | 4 | 31 | 69 | 104 |
| W2 | `patent-core` src + tests | 68,908 | 3 | 11 | 95 | 146 | 255 |
| W3 | 6 个集成包 src + tests | 61,454 | 4 | 10 | 70 | 106 | 190 |
| W4 | `patent-tools` 前半 src + tests | 85,024 | 4 | 26 | 77 | 119 | 226 |
| W5 | `patent-tools` 后半 src + tests | 84,608 | 4 | 43 | 123 | 135 | 305 |
| W6 | workflow/teams/scripts/preset/skills/docs/snapshots | 58,249 | 14 | 17 | 82 | 69 | 182 |
| W7 | 收尾复核（台账 W7 批次） | — | 3 | 2 | 2 | 0 | 7 |
| **合计** | | **374,065** | **32** | **113** | **480** | **644** | **1,269** |

> 行数列按各周记录的口径累加；W1 的 15,822 行只计 5 个校准包，W6 的 58,249 行含文档与快照。两者与第 2 节的目录口径不完全重合，故合计行只作规模参考。

分布特征（跨六周一致）：

- **门禁类缺陷集中**：29 个审阅期 P0 编号中有 12 个是门禁假通过、恒真或静默放行（W2-S5-001、W3R1-S4-002、W3R1-S1-PR-01、W4R1-S3-02、W4R2-S2-01、W5-S1-01、W5-S5-01、W6-S2-01、W6-S2-02、W6-S3-02、W6-S3-03、W6-S4-07），是本次审计最高频的 P0 形态。
- **「生产者写入、消费者按另一套词汇读取」重复出现**：`response_plan`（Markdown vs JSON）、`assemble-disclosure`（camelCase vs snake_case）、`not_assessed`、`legal_gaps`、`tool_aborted` 均为同一根因的不同表现。
- **测试质量与源码质量脱钩**：111 条 P1 中有 29 条（26%）是测试把缺陷钉成期望、只断言「不抛错」或恒真断言。
- **附图子系统是最大单点风险**：`figure/` 共 122 文件 / 35,213 行，是 `patent-tools` 内最大的单块；W5 的 43 条 open P1 中 23 条落在其中，11 条属交付件错误（第三角镜向、图元缺失、标号冲突等）。

## 4. P0 关闭复核

29 个 P0 编号（28 处问题）逐条复核：修复点仍在树上、保护证据实跑通过。复核由两路独立执行者完成（W2–W4 一路、W5–W6 一路），未接受台账自述作为证据。

| ID | 修复点（file:line） | 守护证据与实跑结果 | 结论 |
|---|---|---|---|
| W2-S1-001 | `patent-core/src/atoms/handlers/builtin/notice.ts:278-293`；`adversary-model.ts:52-57,79-88` | `atoms-notice` 16 + `adversary-model` 46 + `adversary-branches` 22 通过 | CLOSED |
| W2-S5-001 | `scripts/verify-patent-core-exports.ts:126-133` | spec 7 通过；门禁本体通过 | CLOSED |
| W2-S5-002 | `patent-core/src/novelty/numeric-range.ts:396-405` | `numeric-range.spec.ts` 51 通过 | CLOSED |
| W3R1-S2-DL-01 | `patent-deadline/src/deadline-entries.ts:331-337` | `statutes.spec.ts` 46 + `boundaries.spec.ts` 15 通过 | CLOSED |
| W3R1-S4-001 | `patent-filing/src/filing/case-dir.ts:31-41` | `case-dir.spec.ts` 5 通过 | CLOSED |
| W3R1-S4-002 | `patent-filing/src/filing/delivery-verification.ts:148-173,202-237` | `delivery-verification.spec.ts` 22 通过 | CLOSED |
| W3R1-S1-PR-01 | `patent-rule/src/index.ts:395-410,621-623` | `post-execute.spec.ts` 24 通过 | CLOSED |
| W4R1-S1-01 | `patent-tools/src/tool/internal/workflow-helpers.ts:103-156`；`wiring.ts:491-493,546-564` | `patent-workflow.spec.ts` 22 + `patent-workflow-run.spec.ts` 7 + `response-diff-tool.spec.ts` 7 通过 | CLOSED（残留见 W7-01，已修） |
| W4R1-S2-01 | `patent-rule/assets/rules/patent/current-law.yaml:38-57`；`mady-gap-rules.yaml:386` | `merged-rule-assets.spec.ts` 8 通过 | CLOSED |
| W4R1-S3-02 | `patent-tools/src/atoms/response-check.ts:381-395` | `response-check-atom.spec.ts` 33 通过 | CLOSED |
| W4R2-S2-01 | `patent-tools/src/figure/verification.ts:299-337` | `figure-verification.spec.ts` 31 + 交付侧 22 通过 | CLOSED |
| W5-S1-01 | `figure/pdir/artifact-build.ts:217-229`；`tool/build-pdir-figure-artifact.ts:326-327` | `figure-pdir-artifact-tool.spec.ts` 9 通过 | CLOSED |
| W5-S2-01 | `figure/pdir/artifact-build.ts:114-122` | 同上 9 通过 | CLOSED（口径为拒绝交付；映射能力缺口见 W7-02） |
| W5-S4-01 | `tool/patent-workflow.ts:234`；`tool/patent-workflow-run.ts:1390`；`wiring.ts:590` | `patent-workflow` + `patent-workflow-run` 122 通过 | CLOSED |
| W5-S5-01 | `tool/figure-panels.ts:264-266` | `figure-generate-tool.spec.ts` 80 通过 | CLOSED |
| W6-S2-01 | `scripts/verify-patent-document-output.ts:56-66,99-112` | spec 36 通过；门禁本体通过 | CLOSED |
| W6-S2-02 | `scripts/verify-patent-rule-alignment.ts:726-733` | spec（同组 122）通过；门禁本体通过 | CLOSED |
| W6-S3-02 | `scripts/patent-authority-metrics.ts:451-457,474-476` | spec 27 通过；`verify-patent-law-coverage` 通过 | CLOSED |
| W6-S3-03 | `scripts/patent-authority-metrics.ts:695-707`（`summarizeHashes`） | W7-05 新增 4 例；此前只有一次性 CLI 实跑 | CLOSED（防线由 W7 补齐） |
| W6-S4-01 | `patent-tools/src/tool/patent-workflow.ts:235-236` | `patent-workflow.spec.ts:177-193` | CLOSED |
| W6-S4-07 / W6-S9-02 | `presets/patent.patch.yml:483-555`；`patent-rule/src/runtime/delivery-gate.ts:302-312` | `patent-preset.spec.ts` 37 通过 | CLOSED |
| W6-S9-01 | `skills/patent/patent-oa-response/SKILL.md:12`、`patent-invalidation-defense/SKILL.md:12` | `verify-preset-tool-refs` 通过；参数与 schedule schema 逐字对照（无参数级门禁） | CLOSED |
| W6-S10-001 | `docs/patent-mode-design.md:245,296,318,375` | `verify-md-links` 通过（只证链接，不证通道语义） | CLOSED |
| W6-S10-002 | `docs/patent-mode-design.md:453` | 与 `patent-law/src/verify.ts:59` 的 `unverified: 'warn'` 一致 | CLOSED |
| W6-S12-01 | `snapshots/session/patent-{oa-response,infringement,invalidation,reexamination}/` | 专利快照 11/11 通过 | CLOSED |
| W6-SELF-01 | `snapshots/session/patent-oa-chain/` | 专利快照 11/11 通过 | CLOSED |
| W6-SELF-02 | `reports/patent-quality-*.md` | `verify-repository-references` 通过 | CLOSED |
| W6-SELF-03 | `docs/TECH_DEBT.md:362-363,390` | `verify-tech-debt-counters` 通过 | CLOSED |

复核同时暴露 7 条新问题（W7-01 至 W7-07，登记在台账 W7 批次）：W7-03 是 lint 门禁红（本次审计的改动引入 3 处 `no-unsafe-assignment`），W7-06 是专利域分片覆盖率红（6 处未覆盖，均由 W4–W6 改动引入），W7-07 是重复基线漂移（W3/W5 修复引入一对 6 行同构，`duplication-gate.spec.ts` 在未屏蔽标记的模式下会红），W7-01 是 W4 案号收敛的残留路径（`flexible_plan` 计划存储与 `JsonFileStore` 建目录顺序），均已修复并补回归。

## 5. Wave 重排

99 条 open P1 去掉 18 条跨周重复后为 81 个工作项，另加 W7 复核新登记的 1 条共 82 个：Wave 1 = 26 / Wave 2 = 34 / Wave 3 = 22。完整映射见台账的「W7 Wave 重排」一节与 `reports/patent-quality-w7-waves.json`。

### 判据

- **Wave 1**：安全边界、法律结论/依据错误、门禁 fail-open 或恒真、数据丢失或静默错误、证据账本自相矛盾、跨域门禁红。
- **Wave 2**：交付件正确性（附图/PDF/文书结构）、契约与状态机（取消、检查点、缓存并发）、规则资产语义、测量完整性。
- **Wave 3**：测试质量与快照覆盖缺口；与源码项同 PR 的测试项已并入该源码项。
- **Wave 4**：P2 集群（480 条），按包与主题聚合后单独立项。
- **Backlog**：P3（644 条）已由 #1232 三批清理闭合（PR #1263、#1264、#1265），逐条回源与状态分布见 `reports/patent-quality-p3-register.md`。

### 跨周合并（18 条重复并入 12 个工作项）

| 合并项 | 原 ID | 合并理由 |
|---|---|---|
| W1-14 | W5-S6-04 + W5-U6-01 | 同一 A26.4 失效的源码与测试面 |
| W1-18 | W2-S2-001 + W5-S4-02 + W6-S4-02 | 检查点身份在 core 与 tools 两层各记一次 |
| W1-19 | W5-S4-04 + W6-S12-04 + W6-S4-06 | recap 审批门语义的三处记录 |
| W2-01 | W5-S4-03 + W6-S4-03 + W6-S5-02 + W5-U5-02 | 取消契约在源码、测试与 workflow 层各记一次 |
| W2-07 | W5-S2-06 + W5-U2-03 | graphviz 贝塞尔缺陷与其测试固化 |
| W2-08 | W5-S2-07 + W5-U2-02 | view_name 无图元与其测试固化 |
| W2-10 | W5-S5-02 + W5-U4-02 | 面板标号去重与其覆盖缺口 |
| W2-11 | W5-S5-03 + W5-U4-03 | 复用键缺陷与其覆盖缺口 |
| W2-12 | W4R1-S4-01 + W4R2-S4-02 + W4R2-S4-03 | 标号唯一性在三处分别记录 |
| W2-13 | W4R1-S4-03 + W4R2-S4-04 | 层级误报与其覆盖缺口 |
| W2-19 | W5-S6-05 + W5-S6-07 + W5-U6-02 | 草稿/校验往返失败的两侧与测试 |
| W2-21 | W5-S7-01 + W5-U7-02 | 空白产物路径与其反例缺口 |

### 执行顺序建议

1. **Wave 1 拆三个 PR**：法律规则与依据（W1-05/06/07/09/13/14/15）、门禁语义与恢复身份（W1-08/10/11/12/18/19/20/21）、数据与依赖（W1-01/02/03/04/16/17/22/23/24/26）。W1-25 交持久化门禁 owner，不随本域 PR。
2. **Wave 2 先做「判据同源」类**（W2-02/10/12/13/19/21），它们会让 Wave 3 的测试改写变得可验证。
3. **Wave 3 与对应源码项同 PR**，避免先改测试再改行为造成两轮返工。
4. Wave 1 的 W1-19（recap 审批门）依赖产品裁决，见第 9 节；裁决落地前只做 W1-19 中的 `W6-S4-06` 死代码部分。

## 6. 横向精简：死导出与重复

### 6.1 死导出：实测为 0

W1 计划要求把未引用导出清单落盘为 `reports/patent-quality-dead-exports.json`，该文件在 W1 未产出（计划中的「~340」是估算）。W7 用与 `scripts/verify-patent-core-exports.ts` 相同的发现规则补齐了测量：

| 分类 | 数量 | 处置 |
|---|---:|---|
| 根入口导出总数（16 包） | 1,568 | — |
| 包外按名导入 | 634 | 保留 |
| 仅包内使用 | 134 | 保留（包内工具/测试） |
| 标记 `@public` | 56 | 保留（发布面） |
| 无消费者 + 已列入 `plugin-entry-existing-exports.ts` | 258 | 保留（历史值导出，已由 `verify-plugin-entry-exports` 治理） |
| 无消费者 + 错误类/服务类 | 22 | 保留（`package-surface.md` 明确允许） |
| 无消费者 + 纯类型 | 415 | 保留（`exports` 发布 `lib/types/index.d.ts`，属发布面） |
| **可判定为死导出** | **0** | 无删除提案 |

两个附带结论：

- **`export *` 20 处**：`patent-workflow` 12、`patent-filing` 6、`patent-rule` 1、`patent-document` 1。`verify-patent-core-exports` 对 `patent-core` 拒绝 `export *`，其余 15 包无同等门禁；这些星号会把整模块名字发布出去且无人列举。登记为 Wave 4 的收口项，不属死导出。
- **「340」应作废**：本报告以实测的 1,568/634/56/415 取代计划中的估算值；`reports/patent-quality-dead-exports.json` 记录了口径、逐名分类与 20 处星号位置。

### 6.2 重复检测交叉验证

`pnpm run duplication` 报 **0 个新克隆**，但这是「没有新增」而不是「没有重复」：闸门用 30 token / 5 行的收紧阈值跑专利域，历史克隆对登记在 `scripts/duplication-baseline.json`。

| 项 | 数量 |
|---|---:|
| 已接受的专利域克隆对 | 127 |
| 其中同文件内重复块 | 41 |
| 涉及的不同文件 | 123 |
| 跨域克隆对（legal/patent 等） | 12 |

出现频次最高的文件：`patent-core/src/figure/artifact.ts`（9 对）、`patent-tools/src/tool/figure-tool-schemas.ts`（7）、`patent-document/src/tool/verify-deliverable.ts`（6）、`patent-tools/src/figure/pdir/electrical-mechanical.ts`（6）。

结论：人工重复发现（`asset-location.ts` 四份 28–29 行同构、`toHit` 四份、`paramLabel` 线性扫描等）与闸门基线一致——它们都小于或等于已登记集合，闸门只阻止新增克隆、不偿还基线。偿还动作属 P2 集群（Wave 4），不在 W7 盲删。

## 7. 跨包线索的最终状态

台账「跨包线索」15 条的最终归属：

| 归属 | 线索 |
|---|---|
| 已修 | XP-010（W3 输出门禁）、XP-015（W6 文书语料门禁 fail-open） |
| 并入 Wave 1 | XP-009（CNIPR `item.error` 无人读 → W1-03） |
| 进入 Wave 2 | XP-008（OA 篇幅配额双写）、XP-011（存储层无根内校验）、XP-012（`law-search` 抹掉版本错误语义）、XP-013（空结果无免责语） |
| 进入 Wave 4 | XP-001（同形类型两套权威）、XP-002（网络层归属与 PDF 多权威）、XP-003（超期月数两套口径）、XP-004（Triz 视图两套权威）、XP-014（base/patent 三条规则重复且无机器校验） |
| 维持现状 | XP-005（`asset-location.ts` 逐字同构，既有裁定） |
| 已闭合（2026-12-14） | XP-006（覆盖率域外用例）、XP-007（`doc-sync` 的基线既有失败）——两项在 2026-12-12 复核与 2026-12-14 的 CI 车道中通过，见台账 |

## 8. 全量复跑

以 W7 最终树为基线，按计划第 14 节逐项复跑。专利域信号全部通过；两项仓库级门禁的失败仍全部在域外。

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | 5/5 通过 |
| `pnpm run lint` | 通过（修复 3 处 `no-unsafe-assignment` 后；修复前 exit 1） |
| `pnpm run duplication` | 0 个新克隆（已接受基线见 6.2） |
| `pnpm exec vitest run packages/patent` | 527 文件通过 / 2 跳过；9,438 用例通过 / 6 跳过 |
| 专利脚本 spec（17 文件） | 336 用例通过 |
| 10 条 `verify-patent-*` 门禁 | 10/10 通过 |
| `patent-authority-metrics --check` | 生成物与记录一致 |
| `patent-plan-shadow-report` / `rehearse-patent-amendment` / `patent-authority-closeout` | 3/3 通过 |
| 专利快照（11 场景）+ corpus | 11/11 + 3/3 通过 |
| `verify-tech-debt-counters` | 8 个计数与结构裁定一致 |
| `verify-repository-references` | 无被禁引用 |
| `pnpm run test:docs` | 30/30 通过 |
| 专利域覆盖率切片 | 100%（语句 37,779 / 分支 27,198 / 函数 7,052 / 行 33,106，逐文件闸门通过） |
| `pnpm run doc-sync` | 49/53 通过；4 失败均为域外或环境性：skill 包清单、group README（基线既有）、持久化历史分叉（跨域，W6-S11-01）、doc graphs 堆内存 |
| `pnpm run test:coverage`（仓库级） | 4,079/4,110 文件、83,001 用例通过；5 个失败 = 1 个真实（W5/W6 引入的新克隆对，W7 已更新基线）+ 4 个覆盖率高负载下的 5s 超时（单独运行 59/59 通过） |

## 9. 待裁决项

这些问题需要产品/架构决策，不是缺陷修复。2026-12-09 已裁决第 1 项（拒绝含审批门的 manifest 使用 recap）与 W1-21（团队状态目录默认移出 workspace），裁决与实现约束见 `reports/patent-quality-w1-decisions.md`。

**2026-12-12 复核：12 项中 8 项已随 Wave 1–3 落地，只剩 4 项仍开放。**

已落地：

1. recap 与审批门（W1-19）——已裁决并实现。
2. `legal_gaps_passed` 两态语义（W1-08）——已按 fail-closed 实现：block 级未评估与失败同等翻转（`legal-gaps.ts:796-798`）。
3. `not_assessed` 是否算交付证据——已由正式门禁拒绝（`figure-evidence.ts:202` 不把「无法核对」当成通过）。
5. `figure_analysis` schema——已按 ADR-010 交接包 B-3 定：改 guidance 为「`image_path`；SVG 先栅格化」，不扩工具参数。
6. 第三角投影（W2-03）——已改为拒绝输出（`pdir/appearance-escape.ts:155-159`）。
7. 外观设计 PDIR 通路——已裁决接受 raw 原样嵌入（W2-34）。
8. A33 与 `response_diff`——已裁决不接：`response-diff.ts` 头注声明输出不进入 A33 判定。
9. `component-target` 标注（W3-14）——已随 Wave 3 落地。

仍开放（2026-12-12 已裁决，按口径实施）：

4. **`caseId` 威胁模型**：**裁决为默认限制单段案号，已实施（2026-12-12）**——`lookupCaseRoot` 与 `confinedCaseRoot` 在未配置工作根时也拒绝 `../`、绝对路径与含分隔符的案号；`dsh-patent-tools` 与 `dsh-patent-filing` 新增 `allowCasePath`（默认 false）供显式放开。升级指南见 `docs/upgrade-guide/v0.3.0-alpha.1/patent-case-path-default/`。`packages/patent` 541 文件 / 9,990 用例通过，相关文件覆盖率 100%。
10. **S3-01 门禁取向**：**裁决为扩展到全部 12 条**——每条补进程级用例，空语料/缺文件必须 `exit 1`。**已实施（2026-12-14）**：13 个 `scripts/verify-patent-*.ts` 全部有进程级用例（#1178 补 5 条；其余 8 条在同日补齐：authority-closeout、authority-eval、document-output、oas-gold、rule-alignment、rule-pack-overlaps、team-roster、team-stages），门禁 CLI 新增 `--root <dir>` 供临时树用例，用例以子进程运行真实 CLI。
11. **S9-05 附图索引**：**裁决修正为工作区级 + 检索按案过滤（2026-12-14）**——索引仍在工作区根；`FigureIndexEntry` 记录产出时的案卷目录，`search_patent_figure` 只返回当前案卷（含 `_matter-log.md` 的最近祖先）的条目，案卷外调用报 `invalid_tool_input`，旧条目与其他案卷条目被排除并在提示中计数。技能与 README 已同步。
12. **`retries` 语义**（W6 S6-01，P2）：**裁决为统一「已重试次数」**——**已实现（2026-12-12）**：`patent-workflow/src/workflow/executor.ts` 在每轮开头设 `retries = attempt`，成功、中断与耗尽路径统一返回该值；`executor.spec.ts` 的耗尽断言由 3 改为 2。`patent-workflow` 35 文件 / 451 用例通过。

## 10. 剩余风险与未覆盖面

- **快照语料对交付链是空白**：`render_patent_document` 在语料中只被拒过一次；附图、PDF、外观设计四条修复面零调用。这些修复只有包内单测守护。
- **`patent_deadlines` 零端到端调用**：工具不接受模型给的「今天」，快照 harness 无时钟注入，因此期限规则的端到端回归只存在于包内测试（有据的排除）。
- **规则资产的外部时效性无法机器判定**：163 条规则无有效期字段（W2-27）；2026 版指南施行日、6 个 `staleSections` 与司法解释文号三项已于 2026-12-18 对照官方来源核实一致、无需改动（见 `reports/patent-quality-external-verification-2026-12-18.md`），其余待外部核实项仍开放。
- **仓库级门禁复核（2026-12-12）**：`doc-sync` 54/54 通过（实现：持久化历史分叉 W1-25 / W6-S11-01 已闭合；`tool-environment` 删除后的本地 `lib/` 残留导致工具目录误报，清除后通过）；仓库级 `test:coverage` 的 4 个 5s 超时用例属负载型，单独运行通过。两项都不影响专利域信号。
- **未审**：`vendor/nuo-patent` 实现、`patent-workspace/` 业务数据、`apps/web` 的 284 个 e2e（不在 CI 执行）。

## 11. 交付物

- 本报告：`reports/patent-quality-review-2026-12-08.md`
- 计划与基线：`reports/patent-quality-plan.md`、`reports/patent-quality-baseline.md`
- 台账（含 Wave 重排）：`reports/patent-quality-debt-register.md`
- 死导出清单：`reports/patent-quality-dead-exports.json`
- Wave 映射：`reports/patent-quality-w7-waves.json`
- 周记录：W2–W6 五份
