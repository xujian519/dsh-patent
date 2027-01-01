---
name: patent-workspace-layout
description: 专利案卷目录内的文档组织：可配置工作根目录下每个案子一个子目录，落盘规则与命名规范。开始新案子或需要组织专利作业产物时使用。
---

# 工作目录与文档组织

案卷文件在操作者本机的工作根目录里。工作根目录可配置，典型值是 `/Users/xujian/工作`，不是唯一硬编码路径。一个案子一个子目录 `<工作根目录>/<案号>/`，内含 `_matter-log.md`。多个案子共用本仓库：不要为每个案子另建 Cursor 或 git 项目，也不要另建一棵忽略该根目录的 `patent-workspace/` 树。书写落在该案卷目录的磁盘文件上，不进云端，也不进 `knowledge.db`。工作台只保存文件夹索引（元数据与 workspace_path），账本是 `~/.dsh/workbench` 下的 SQLite。决定见 `docs/adr/ADR-001-matter-folder-index.md`。

## 目录约定

下列路径都相对 `<工作根目录>/<案号>/`。

- `00-交底书/`：输入，技术交底书（docx/pdf/md）。
- `01-检索/`：检索式、检索报告（.md）、下载的对比文件原文。
- `02-对比文件/`：精选对比文件 D1/D2/…，命名规范 `D1_<公开号>.pdf`。
- `03-分析/`：交底书理解、新颖性/创造性/侵权/无效分析报告。
- `04-撰写/`：现行稿（当前有效版本）：权利要求书、说明书、摘要（.md 起草 → render_patent_document 出 html/pdf）。新稿一律写在本层根目录，版本递增（`_v2`、`_v3`…），同一文档的旧版不得并排留在根目录。
- `04-撰写/历史版本/`：被取代的旧版稿件（平铺，文件名版本号不改）。由文件夹助手/案卷整理移入，DSH 只写新稿、不自行移动或删除旧稿。
- `04-撰写/过程/`：投影 txt/json、脚本、`*_work`、render/build 输出、复核记录等中间产物。
- `04-撰写/_归档/`：过期/废弃产物，按 `YYYYMMDD_原因` 命名（移入本目录即归档，原件不删除）。
- `04-撰写/附图/`（若该案沿用 `figures/` 则保持原名）：人工整理或历史案件沿用的附图源文件与导出件；`generate_patent_figure` / `generate_structure_figure` 未显式指定输出目录时默认写 `04-撰写/` 根，受管制图工作台物化到 `04-撰写/figure-sources/<figureId>/`。
- `客户反馈/`（案卷根，跨阶段）：客户/发明人返回的原始材料（批注稿、意见、补充资料），命名 `YYYY-MM-DD_<来源：客户|发明人|内部>_原文件名`；原件只读、不改内容、保留批注；与 `甲方/`（甲方 bot 专属产出目录）区分。撰写/修订前先读其中最新反馈。
- `04-撰写/cad-models/`：三维建模源与导出模型：外部 dsh-cad-studio 的建模源副本（`*.json`）与经 `cad_studio_export` 导出的 STEP/BREP；`generate_structure_figure` 的 `model_path` / `model_paths` 与正式结构线稿从这个目录取模型。；正式结构/装配证据链可在宿主工具内依次调用 `import_cad_source` → `register_cad_component` → `save_cad_binding_table` → `resolve_cad_mapping` 取得不可变来源、登记与解析快照，再走 `build_pdir_figure_artifact` 的 `prepare`/审批/`build`；`generate_structure_figure` 只报告来源完整性，不强制开启 `cadSourceGate`，也不破坏旧人工 `model_path` 流程
- `05-答复/`：审查意见通知书、答复意见。
- `99-知识库/`：项目级沉淀：判例摘录、法条速查、检索技巧（随作业积累）。
- `_case-registry.md`：案子清单：案号、状态、阶段产物索引。
- `_matter-log.md`：案件事件日志（只追加；见 patent-matter 技能）。
- `.patent-teams/`：patent-teams 团队状态目录（dsh-patent-teams 插件写入，业务产物禁止入内）。

## 落盘规则

- 检索记录落盘即模式自带的"记忆"：后续作业先查 `99-知识库/` 与 `01-检索/` 再上网（用 fs-search / grep 召回）。
- 每份交付物（分析报告、权利要求书、答复意见）附证据附录：法条来源、对比文件路径、检索式与日期、数字计算依据。
- 分析报告按案号命名 `03-分析/XX_<类型>.md`，检索报告按日期命名 `01-检索/YYYY-MM-DD_<主题>.md`。
- 正式交付文档（场景模板渲染 html/pdf 或 docx）与对应 md 定稿同目录存放：检索报告 → `01-检索/`，撰写申请文件 → `04-撰写/`，分析/比对意见 → `03-分析/`，答复/补正/复审文书 → `05-答复/`；命名 `<案号>_<场景>_v<版本>.html|pdf|docx`。渲染产物登记 `_matter-log.md`（动作=交付，见 patent-matter 审计链）。
- 撰写区归档交文件夹助手/案卷整理执行：DSH 不新建 `_vN_work`、`_render` 之类杂项目录，中间产物写 `04-撰写/过程/`；被取代的旧版由文件夹助手移入 `04-撰写/历史版本/` 并在 `_matter-log.md` 追加 `归档` 事件（`changes` 写明「整理」，`artifacts` 写移入后的路径，见 patent-matter）。
- 收到客户反馈原件由文件夹助手用 `action=归档` 落 `客户反馈/` 并登记 `_matter-log.md`（`artifacts` 写原件路径，`changes` 写明「客户反馈」）；DSH 只在 `客户反馈/` 只读使用，不移动、不改写原件；DSH 在 `修订`/`撰写` 轮只登记新稿产物，不重复登记反馈原件。
- 受管（managed-local）工作区的会话中，未声明受管准入类别的工具（`bash`/`glob`/`grep`/`skill` 等）会被拒绝；读取案卷文本与 `客户反馈/` 文本用 `read` 工具，`.docx` 等二进制走文档解析通道。
- 试点（未立案的演练/示范）不豁免留档：目录内 `_case-registry.md` 显式标注「试点不立案」（对照对象/日期/范围）；产物至少含「试点→资产」对照清单（结论句/去处/状态，含未回灌项）与归档位置（落试点目录）。

## 开工前检查（外部依赖）

建案前先确认作业要用到的外部依赖，缺哪项就在该案里避开或明确降级（不要等到工具报错才发现）：

| 依赖 | 用途 | 检查方式 |
|---|---|---|
| cnlaw 法律底座（端点与启用状态以系统提示的 cnlaw 声明段为准） | 法条/审查指南/判例核验、创造性四步证据包、案件决策链 | 声明段给出端点即就绪（`mcp__cnlaw__*` 优先）；声明为未启用或端点不可达时退回 `patent_case_search` / `patent_kg_query` 并说明 |
| 用户级检索技能（`~/.agents/skills/` 下的 cnipr-search-download / cnipa-query / google-patents-search） | CN 检索与法律状态、官方法律状态、外国/全球检索通道 | 在 `~/.agents/skills/` 下可见即就绪；缺失时按 patent-prior-art-search 的随包通道退档（`patent_search` / `patent_metadata` / `web_search`）并在检索报告写明 |
| ego-browser（ego lite，PATH 上） | CNIPR/CNIPA/Google Patents 检索与登录态复用 | `pnpm` 之外的 CLI 探测；缺失时 `patent_pdf_download` 自动改走页面解析 + HTTP 下载 |
| FreeCAD 1.1+（本机 `/Applications/FreeCAD.app`，工具按绝对路径探测，无需进 PATH） | 三维模型结构线稿 `generate_structure_figure` | 仅三维模型的案子需要；无三维模型时可忽略 |
| dsh-cad-studio（外部插件，可选） | 三维建模与 STEP/BREP 导出（`cad_studio_measure` / `cad_studio_check` 校核后用 `cad_studio_export` 写到 `04-撰写/cad-models/`） | 本会话工具清单出现 `cad_studio_*` 即就绪；缺失时由用户提供现成 STEP/BREP 或其他 CAD 导出，不要声称已完成建模 |
| RDKit 与化学识别引擎 | 化学结构/名称 → SMILES | **本构建未接入该引擎**（RDKit 只是缺失件之一），化学结构的案子一律人工复核，不要依赖 `recognize_chemical_structure` 出 SMILES |
| knowledge.db | `patent_case_search` / `patent_wiki_search` / `patent_kg_query` | 缺库时知识工具执行期 fail-loud，按 `packages/patent/patent-knowledge/README.md` 安装 |

## 质量门禁

证据附录缺失即视为未完成，交付前由 patent-quality-gate 拦截。
