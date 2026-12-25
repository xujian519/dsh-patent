---
name: patent-document-polish
description: 专利正式文档输出规范（文档专员/单会话通用）：按场景选择模板把定稿内容组织成正式交付文档，矫正（术语一致性、法条引用格式与出处、数字/日期/期限、编号层级、文书称谓），美化（模板渲染、品牌注入、A4 版式、md 起草 → html/pdf 或 docx 交付）。需要输出或检查正式专利交付文书时使用。
---

# 专利文档输出规范

把已定稿内容（各成员/角色的分析结论、起草稿）转化为**符合场景的正式交付文档**。只做文本组织、矫正与美化；**不改变实体结论**（权利要求布局、无效理由组合、诉请金额等判断仍归对应角色与 HITL）。

## 场景 → 模板映射

正式文书一律优先用 `render_patent_document` 的场景模板渲染；无对应模板的简单函件走 md 起草 + docx/HTML 公文式输出。`claims-spec` 固定为审阅稿·非提交件，正式申请文件只认 `build_patent_filing` 的 formal 交付记录。

| 场景 | 模板 id | 说明 |
|---|---|---|
| 立案 / 可专利性初判 | `patentability-opinion` | 可专利性分析意见书 |
| 检索 | `search-report` | 检索报告 |
| 检索（表格式记录） | `search-report-form` | 表格式检索报告（复刻《表格 220701》检索记录版式） |
| 撰写 | `claims-spec` | 仿正式申请文件 DOCX 样式的权利要求书 + 说明书 + 说明书附图 + 说明书摘要（审阅稿·非提交件；封面单独一页，附图标记用段落；正式提交件走 `build_patent_filing deliveryProfile=formal`） |
| 答复审查意见 | `oa-response` | 意见陈述书 + 修改对照 |
| 补正 | `rectification-response` | 补正书（对补正通知书答复 + 替换页清单） |
| 复审 | `re-examination-request` | 复审请求书 |
| 无效 | `invalidation-opinion` | 无效宣告请求书（对外件；不载引用日志、结论分档与缺口披露） |
| 无效（内部评估） | `invalidation-analysis` | 内部无效分析意见（载引用日志、结论分档与缺口披露；不写对外请求句） |
| 无效（被请求人答辩） | `invalidation-defense` | 无效宣告程序意见陈述书（专利权人侧的对外件：程序性意见、质证意见、权利要求书修改、逐项答辩；流程与依据见 patent-invalidation-defense 技能） |
| 评价报告转制 / 模拟 | `right-evaluation-report` | 专利权评价报告（转制收到的报告，或抬头显著标注的模拟件） |
| 侵权比对 | `infringement-opinion` | 侵权比对意见书 |
| 诉讼文书 | `litigation-pleading` | 起诉状 / 答辩状 |

## 矫正清单（输出前逐项检查）

1. **术语一致**：技术特征、部件名、参数名与权利要求书/对比文件/分析稿完全一致，同义改写但不得引入新概念。
2. **法条引用**：格式统一为「专利法第 X 条第 Y 款」「专利法实施细则第 X 条」，引用处可见出处（工具/本地基线/审查指南），正文与证据附录一致。
3. **数字与日期**：期限、日期、费用以工具计算结果为准（禁止心算）；日期统一 ISO（YYYY-MM-DD）；金额单位一致。
4. **编号层级**：章节用 1. / 1.1 / 1.1.1；条款、理由、证据编号连续无跳号；交叉引用（「如权利要求 X 所述」「前述第 X 项理由」）指向正确。
5. **称谓与落款**：文书中当事人、代理人、合议组/裁判称谓与场景立场一致（无效请求人/专利权人、原告/被告）；落款、日期、文号齐全；正式版去除内部标记（密级、草稿水印）。
6. **无模板味**：删除空话套话、重复结论、无出处断言；每条实体结论保留来源类型与 pin-cite。

## 美化清单

1. **选对模板**：按上表映射选择，模板 slot 逐项填充；缺输入即打回补证，禁止留空渲染。
2. **渲染**：`render_patent_document` 传 `template`、`draft`（受控草案，槽位清单与必填项以草案校验报错和所选模板的 SKILL 为准）、`outputName`（`<caseId>-<场景>_v<版本>`，中文草稿名可直接使用）、`caseId` 使产物落 `data/cases/<caseId>/outputs/`；有事务所品牌时传 `brand` / `brandPath`。交付件只走这一条渲染路径——不要用 headless Chrome、pandoc、LibreOffice 手工渲染。
3. **版式**：遵循模板品牌契约（A4、`16mm 18mm 18mm 18mm` 边距、`--sati-doc-*` 变量、语义徽章色）；结论/风险用语义色徽章而非装饰。
4. **docx 交付**（officecli / docx 能力可用时）：由渲染/定稿 md 转换而来，修订以 tracked changes 呈现，输入原件未被改动；否则交付 html/pdf + md 定稿。
5. **失败降级**：PDF 失败时 HTML 已存在即算渲染成功，如实报告 `pdfError`。

## 交付流程与 HITL

1. 收齐定稿内容与输入（来源、对比文件路径、法条出处、数字计算依据）。
2. 附图与标号：三维模型图先由外部 dsh-cad-studio 建模并用 `cad_studio_measure` / `cad_studio_check` 校核，再由 `cad_studio_export` 把 STEP/BREP 导出到案卷 `04-撰写/cad-models/`（同时保留建模源副本或记录插件版本），然后走 `generate_structure_figure` 出结构线稿、件号、局部放大、中心线与落版；正式结构/装配证据链可在宿主工具内依次调用 `import_cad_source` → `register_cad_component` → `save_cad_binding_table` → `resolve_cad_mapping` 取得不可变来源、登记与解析快照，再走 `build_pdir_figure_artifact` 的 `prepare`/审批/`build`；`generate_structure_figure` 只报告来源完整性，不强制开启 `cadSourceGate`，也不破坏旧人工 `model_path` 流程；`cad_studio_sheet` 仅作内部工程图校核，其图框、标题栏、尺寸、BOM、球标与文字标注不符合《专利审查指南》第一部分第一章 4.3 的要求，不得作为说明书附图提交。图面标号由 `generate_patent_figure` 出图时按 `labels[]` 内嵌，**只有自绘或外部来源的 SVG** 才用 `add_patent_figure_references` 补标号；核验说明书文字标记与图面逐号一致走 `validate_specification`，已生成附图的检索用 `search_patent_figure`（索引是**工作区根**下的一份 `.sati/figures-index.json`，由 `analyze_patent_figure` 写入；条目记录所属案卷，工具只返回当前案卷的附图，须在案卷目录内调用——他案条目与无案卷记录的旧条目都不返回）；生成后建议先用 `preview_patent_figure` 栅格化为预览 PNG 目检（模型声明图片输入时直接返回预览图；否则按返回路径查看），再走 `verify_patent_figure` 自检（交付前带 `delivery_review=true`），`analyze_patent_figure` 只把附图图片转成结构化描述，不做几何自检，不能代替自检；成文附图附件与摘要附图的拼版用 `assemble_patent_figures`（验收引用为案件级，figures 按落版顺序给出路径与图号，摘要图号给图序），交付前的图面复核与体例判据见 `patent-quality-gate`；不要用临时脚本（`_fig_check.py` 之类）代替这几步——脚本产物不进附图索引、不可复查。
3. 按场景选模板 → md 定稿（矫正清单 6 项）→ 渲染（美化清单 5 项）→ 产物与交付摘要。
4. 交付放行确认与 `patent-quality-gate` 的收口 ask_user_question **合并为一次**：向用户展示产物路径、矫正要点、渲染结果（含 PDF 失败项），用户确认后才交付；不重复打扰。
5. 产物登记：未接管案件交付前用 `matter_log_append` 留档；受管案件在候选被采纳并提交后调用它登记已核实事件（动作=交付/修订，产物须为已提交且物化一致的版本，`supersedes` 写本轮取代的旧版），工具写入不可变事件并重建 `_matter-log.md`，文件头保留来源与版本元数据（见 patent-matter 审计链）。

## 边界

- 不参与实体判断：权利要求布局、无效理由组合、争辩策略、诉请金额均由对应角色决策并过 HITL，文档专员只整理、矫正、美化。
- 对抗场景中，双方文书各行其是；文档专员对同一份定稿做文体整理，不评判立场对错。
- 单会话（未建团队）同样适用本规范：输出正式文档前走一遍矫正清单与渲染。
