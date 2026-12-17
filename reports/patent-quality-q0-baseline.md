# 专利质量共性问题治理 — Q0 基线复核与回归夹具

- 日期：2026-12-16（Asia/Shanghai）
- 基线：#1209/#1210/#1211 合并后的 `origin/master`
- 方案：`.agents/plans/2026-12-16-patent-quality-common-issues-plan.md`（v3）
- 范围：只读复核与测试夹具/断言辅助；未修改产品行为

## 一、v3 §二代码事实复核

在最新 master 逐条回源，事实均成立，仅部分行号因 #1209–#1211 合并发生位移（本记录不保留易过期的行号）：

| 事实 | 复核文件 |
|---|---|
| 摘要规则与生成器保留关键词行，测试锁定旧行为 | `packages/patent/patent-tools/src/tool/spec-abstract.ts`、`draft-specification.ts`，及摘要/说明书/atom/filing 测试 |
| `build_patent_filing` 不要求 workflow；claims-spec 渲染要求披露 workflow；`validate_specification` 证据未要求 `passed=true` | `packages/bundle/web-app/presets/patent.patch.yml` |
| 成文预检只阻断 `structure/figures/abstract/prohibitions/title`，`auditFilingDraft()` 未接收 `figure_analysis`、`numeral_table` | `packages/patent/patent-tools/src/tool/internal/filing-form-audit.ts` |
| 摘要附图与说明书附图共用 `figure_width_cm=14.5`，无节级图宽与落版字高度量 | `packages/patent/patent-filing/assets/spec/申请文件.json`、`assets/engine/build.py` |
| 转路径后字高/净距只读 `scan.texts`，`textCount=0` 不自动产生 `not-measured` | `packages/patent/patent-tools/src/figure/render-check-findings.ts`、`src/wiring.ts` |
| error 档图证据要求正式 PDIR artifact、五项检查、人工审批、源图与交付媒体一致 | `packages/patent/patent-filing/src/filing/figure-evidence.ts`、`delivery-verification.ts` |
| `acceptanceRef` 为内容寻址字符串；验收文件与交付记录均无 `evidenceGrade` | `packages/patent/patent-core/src/figure/acceptance.ts`、`packages/patent/patent-filing/src/filing/delivery-manifest.ts` |
| `verify_deliverable` 读取已有交付件，比较字节、mtime 与 HTML 合规 | `packages/patent/patent-document/src/tool/verify-deliverable.ts` |
| `buildFiling` 写盘后运行 `verifyFiling`，但 figure delivery 记录先于验收写入 | `packages/patent/patent-filing/src/filing/engine.ts` |
| `patent_workflow_run.completed` 只表示执行完成、无降级/中断，不表示质量门通过 | `packages/patent/patent-tools/src/tool/patent-workflow-run.ts` |
| `draft-quality-ledger` 固定读取 `legal_gaps_passed`，缺信号为未评估，存在未评估即不能 `passedAll` | `packages/patent/patent-core/src/quality/ledger.ts` |
| 申请人/发明人/请求书等著录信息不进入成文 docx；claims-spec 默认带密级/免责声明/落款 | `packages/patent/patent-filing/src/filing/fromDraft.ts`、`packages/patent/patent-document/assets/templates/patent/claims-spec` |

外部案卷中的 EMU、SVG 元素数量与门禁绕行记录仅作为夹具来源；本次未重新独立审阅原案卷。原始案卷目录未修改、未复制无关文件。

## 二、三案最小夹具（`scripts/fixtures/patent-defect-corpus/cases/`）

- `manifest.json`：三案草案/附图/日志摘录与缺陷对照清单。
- 技术文稿保留；`meta` 的申请人、发明人、代理机构统一改为 `待补录`，案号改为 `fixture-*`，日期固定 `2026-01-01`，绝对附图路径换成本地夹具文件名。
- 案卷日志只保留脱敏摘录，不含日期、真实路径或机构/个人名称。
- 缺陷命中/干净对照：
  - `abstract-keyword-line`：`03-abstract-keyword.hit.txt`（旧版含 `关键词：` 行）↔ `03-abstract-keyword.clean.txt`（修订版无关键词行）。
  - `figure-text-outlined`：`um005-fig1.svg`（0 个 `<text>`，标号为路径）↔ `hongjiang-fig1.svg`（11 个 `<text>`，含 `font-size`）。
  - `content-hygiene`：`hongjiang-claims-spec-excerpt.hit.txt`（真实 claims-spec 渲染标记：XX 事务所、待补充、关键词行、免责声明、落款）↔ `hongjiang-claims-spec-excerpt.clean.txt`（去掉上述标记）。

## 三、最终文件独立断言辅助

`packages/patent/patent-filing/tests/final-artifact.ts`：

- `inspectFinalDocx(path)`：用 `fflate` 重新解压实际 `.docx`，解析正文段落（含表格）、页眉/页脚、`word/media/*` 字节与 SHA-256、`wp:extent` 图片尺寸（EMU/毫米）、分节数与整文件 SHA-256；不复用 `verify.py` 的返回结果。
- `inspectFinalPdf(path)`：用 `pdf-lib` 重新加载实际 `.pdf`，报告页数、页面尺寸（毫米）、内嵌图片对象数、SHA-256；文本提取依赖可选的 `pdftotext`，不可用时返回明确 `unavailable`，不把缺失当通过。

## 四、验证命令与结果

```sh
pnpm exec vitest run scripts/patent-quality-fixtures.spec.ts
pnpm exec vitest run scripts/patent-defect-eval.spec.ts
pnpm exec vitest run packages/patent/patent-filing/tests/final-artifact.spec.ts
pnpm run typecheck
pnpm run test:docs
pnpm run verify-translation-pairing
```

结果（2026-12-16，本工作树；Node v22.22.3）：

- 夹具与最终文件断言：2 个测试文件、11 项测试通过；缺陷评测：20 项测试通过。
- `typecheck`：5 个编译门全部通过。
- `test:docs`：31 项门禁全部通过；`verify-translation-pairing`：1785 对文档一致。
