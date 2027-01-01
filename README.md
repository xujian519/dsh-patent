# DSH Patent

[![CI](https://github.com/xujian519/dsh-patent/actions/workflows/ci-fork.yml/badge.svg)](https://github.com/xujian519/dsh-patent/actions/workflows/ci-fork.yml) [![Status: 开发者预览](https://img.shields.io/badge/status-developer_preview-orange)](SAFETY.zh.md) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Node.js ^24.22.3 || >=26.13.1](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-339933?logo=nodedotjs&logoColor=white)](package.json) [![pnpm 11.28.5](https://img.shields.io/badge/pnpm-11.28.5-F69287?logo=pnpm&logoColor=white)](package.json) [![Upstream: DeepSeek Harness](https://img.shields.io/badge/upstream-DeepSeek_Harness-1f6feb)](https://github.com/deepseek-ai/deepseek-harness)

[English](README.en.md) | 中文

**DSH Patent** 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的专利与法律实务分支。上游 harness 由 [DeepSeek AI](https://deepseek.com) 开发，其中产品的每一部分都是插件——模型适配器、工具注册表、会话日志、agent 循环本身——均可通过配置替换；本分支保留这一**一切皆插件**架构（由 [Cordis](https://github.com/cordiverse/cordis) 驱动，[设计论文](https://arxiv.org/abs/2608.25512)），并在其上叠加专利与法律领域能力：全链路专利制图工程、结构化发明表示、确定性质量门禁与中国专利成文。

上游文档：[https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

仓库规模速览：**30 个专利/法律领域包 · 159 个内置技能 · 13 个附图专用工具 · 4,583 个 TypeScript 测试 · 1,824 篇中英文档**。

> **开发者预览。** 本分支正在快速迭代，**未来将出现破坏兼容性的变更**。输出为起草辅助，**不构成正式法律意见**。运行本项目前，请阅读[安全说明](SAFETY.zh.md)。

## 核心特性

### 专利制图：从 CAD 图纸到可电子交付的全链路

附图是本分支投入最重的工程之一：**13 个附图专用工具、20 个制图子模块**，覆盖附图生产的完整生命周期。这样的工程化深度在开源专利工具中罕见。

- **CAD 真实投影**：对接本机 FreeCAD（TechDraw），把 STEP/IGES/BREP 三维模型投影为等轴测/三视图黑白线稿，件号引线锚定到真实顶点投影——不是示意框图；CAD 侧另有绑定、部件注册表、几何确认、几何事实、豁免流程等 10 个专用模块；
- **PDIR 分层制品**：案件级语义层（PDIR-S）与全毫米坐标层（PDIR-G）分离，坐标只允许 Solver 写入；`build_pdir_figure_artifact` 编译出可正式交付的附图制品；
- **图文双向一致**：附图标记表与说明书、权利要求逐号双向一致（细则 21 条 2 款）；`check_claim_figure_coverage` 以纯确定性校验核对权利要求特征在图面的标号与关系，语义判断留人工确认；
- **图面视觉复核**：`verify_patent_figure` 检出只有画面上看得出的缺陷——标号被线条贯穿、引线交叉、字高低于下限；
- **多模态理解与检索**：`analyze_patent_figure` 识别结构图/流程图/电路图/方框图/示意图/分解图/剖视图并生成附图说明；`search_patent_figure` 按技术特征、部件或标号检索附图；
- **法域感知拼版**：`assemble_patent_figures` 按目标法域写法落图号（图1 / Fig. 1 / FIG. 1；中国单幅编号，PCT/USPTO 单幅不编号），经人工审批签发内容寻址凭证后，进入申请文件读回验证与电子交付核对。

### 专利模式与法律模式，随 Web UI 交付

| Agent 预设 | 覆盖 |
|---|---|
| **专利模式**（Patent Mode） | 交底书理解、现有技术检索、新颖性与创造性分析、权利要求与说明书撰写、审查意见答复、无效宣告、复审、侵权比对；内置 16 个专利技能与 9 项交付前质量门禁 |
| **法律模式**（Legal Mode） | 13 个业务领域、130 个法律技能（诉讼/劳动/公司/商事/知产/AI 与数据合规等），含最高法 105 份官方文书样式选型起草；法条引用核验、证据"三性"评估、案例与法规检索、法律服务质量门禁 |
| **专利流程**（Patent Flow） | 7 个流程技能：立案、申请、审通/答审、确权争议、案卷管理、授权登记与年费、PCT 与外国申请——覆盖申请全生命周期 |

另有 chat / standard / minimal 等基础预设。patent 预设还内置**基准驱动的自我进化**：按私有评分表优化代理状态，分数不升即回滚，整状态快照版本化，且与真实案卷完全隔离。全部预设随 Web UI 组合包交付。

### PFIE 四元组：结构化的发明表示

交底书被解析为 **PFIE 四元组**——技术问题（Problem）、发明认知（Insight）、技术特征（Feature）、技术效果（Effect），作为贯穿检索、撰写与审查的共享中间表示：

- 每条发明认知**必须有原文锚点**，并经发明人确认后才进入后续流程；
- 语义关系审查对照 Problem–Insight–Solution–Effect（[PISE 论文思路](reports/2026-12-22-pfie-pise-implementation-plan.md)）实施：`认知⇒方案`、`方案⊨问题`、`方案⇒效果` 三类关系给出 supported / gap / uncertain 三态结论，原文引用经程序定位校验；
- 发明构思探索（澄清 / 分解 / 评估 / 扩展）生成的候选与事实层隔离，只有发明人确认并补充依据后才能进入新一轮运行。

设计与实现详见[专利模式设计文档](docs/patent-mode-design.md)。

### 质量门禁是代码，不是提示词

- **法条引用核验**：`law_verify` / `legal_law_verify` 六种判定逐条核验法规与司法解释引用，包括"与所引命题不符"的命题级匹配；
- **交付前质量门禁**：9 项必查——引用核验、检索证据链、期限与官费禁心算、附图标号双向一致、图面复核等；
- **审批门**：工作流审批门的放行决定不可由模型自行声明，须经审批服务放行；
- **申请文件八门审查**：`filing_review` 固定八道检查，产出内容寻址 receipt；
- **证据"三性"确定性评分**：关联性 / 合法性 / 真实性按民诉法证据八分类纯程序评估，无模型调用；
- **对立审查员三层隔离**：审查意见答复由独立的"对方审查员"模型换位复核——只读通知书与权利要求、禁读己方推理产物、输出层再做泄漏扫描，分歧按 agreement / disagreement / missed_by_baseline 三态报告；
- **锚点逐字校验**：模型给出的说明书摘录必须逐字命中原文并回填坐标，定位失败即阶段失败；
- **确定性规则与清单**：71 条 checker 规则（47 场景 + 24 推理模式）、三领域缺陷清单共 91 项（30/28/33），每项要么机器判定、要么显式留人工；**反套话引擎**以 43 分五维确定性评分约束权利要求与意见陈述书文风，篇幅预算按 10 份真实答复稿定标。

### 中国专利全链路

- **CNIPA 成文与电子交付**：申请文件 DOCX 体例断言 → 官方 WORD 转 XML 案卷包核对 → 电子交付三阶段报告，直到"待人工提交"；
- **多数据源检索**：Google Patents 关键词/布尔检索 + CNIPR 全文与法律状态 + PatSnap 渠道，PDF 获取三通道自动降级；
- **确定性期限与官费计算**：细则送达与期间规则、节假日顺延、PCT 30/32 月期限、官费/年费/费减计价（金额只报转录值，verified / unverified / unrecorded 三态披露）。

### 撰写知识库

- **法条资产**：随包分发 18 件法条 YAML，覆盖法律、行政法规、部门规章、司法解释四层（专利法、实施细则、审查指南、侵权解释一/二等）；
- **法律语料**：3 万余件无效与复审决定、审查指南与知识图谱随部署引导安装，创造性三步法从语料拉取四步可溯源证据包；
- **TRIZ 发明原理**：40 条发明原理 + 39×39 Altshuller 矩阵 + 分离原理随包只读查表；
- **18 条撰写模式**：实施例矩阵、A33 修改预埋、马库什并列下位、数值范围退路等，确定性匹配——同查询永远同结果。

### 多智能体团队

14 角色专利团队目录（含制图员、文档专员），12 个组队调度工具，可按案件组建分工并调度。

### 内置工作流

`patent_workflow_run` 提供 9 个工作流：披露分析 → 新颖性 → 创造性 → 可专利性 → 审查意见答复 → 无效宣告 → 复审 → 侵权分析 → 申请预检，附审批门与复核回退。工作流跑在 BSP 图执行引擎上：超步检查点崩溃可续跑、Reducer 确定性合并、外部依赖不可用时数据级降级继续运行。完整工具面见[工具目录](docs/tool-catalog.zh.md)。

### 平台：Web UI、桌面与 SDK

- **Web UI**：75 个界面插件包——专利工作台（PDIR-S 部件关系树、四态检查、定位问题回原文）、撰写托管会话（分阶段候选、快照、导出、DOCX 提取）、交付 Studio（模型声称的质量门 vs 机器实检**并排展示**）、浏览器审批与远程配对登录；
- **桌面应用**：Electron 壳覆盖 macOS（Intel / Apple Silicon）、Windows（x64 / ARM64）、Linux 五类打包目标，stable / develop / nightly 三条自动更新通道；无签名环境也有 GitHub Release 分发通路；
- **Python SDK**：`deepseek-harness-sdk` 高层 turns API + 子进程 JSON-RPC，另有免 Node.js 的 runtime wheel；
- **可审计与安全**：模型可见即日志——每次模型请求都能从会话事件日志完整重建回放；文件写入限定工作区；审批 fail-closed、单次有效且写入审计日志；
- **工程纪律**：4,583 个 TypeScript 测试文件、每夜 race-stress 竞态演练、16 个性能基准场景、27 条 CI 流水线、SBOM 双格式随仓、遥测可一键关闭。

## 实际界面

以下截图来自真实运行：制图工作台加载脱敏演示案件；法律模式与 headless 为真实模型轮次（读取演示交底书后的真实输出）。

![制图工作台——PDIR 部件树与图纸逐项检查](assets/workbench.jpg)

*制图工作台：图纸版本管理、逐项检查（引线规范、文字与线条冲突、语义层留人工确认）与 PDIR 部件关系树。*

![法律模式会话——真实模型轮](assets/legal-session.jpg)

*法律模式：真实模型轮读取交底书后给出三句话概括。*

![Headless 真实输出](assets/headless-terminal.png)

*Headless——`pnpm dsh --profile headless` 的真实命令行输出。*

<a id="run"></a>

## 快速开始

| 前置条件 | 版本 | 说明 |
|---|---|---|
| Node.js | `^24.22.3 \|\| >=26.13.1` | 由 [`package.json`](package.json) 的 `engines` 锁定。 |
| pnpm | `11.28.5` | 由 `packageManager` 锁定。 |
| DeepSeek API key | — | 从 [platform.deepseek.com](https://platform.deepseek.com/) 获取。模型调用必需，启动不必需。在 Web UI 的**设置 → 模型**中填入；命令行运行则在环境变量中设置 `DEEPSEEK_API_KEY`（仓库根 `.env` 亦可）。 |

<a id="run-from-source"></a>

### 1. 构建并启动 Web UI

本分支的能力需要从本仓库构建；上游发行包不包含这些能力。

```sh
git clone https://github.com/xujian519/dsh-patent.git
cd dsh-patent
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` 会准备仓库产物；`pnpm dsh web` 会直接使用这些已构建产物，不会重新构建。Web UI 默认在 `http://127.0.0.1:3080` 启动，本机启动时用默认浏览器打开页面。传入 `--no-open` 可仅运行服务器而不打开浏览器；通过 SSH 启动时只打印宿主机 URL，因为本地转发地址由 SSH 客户端或编辑器持有。

### 2. 运行首个专利任务

1. 按上述方式启动 Web UI，打开**设置 → 模型**，填入 [DeepSeek API key](https://platform.deepseek.com/) 并保存。
2. 打开一个案卷：在工作根目录（`workbenchCaseRoot`；例如 `~/patent-work/<案号>/`）下建立案卷文件夹，并在其中放入 `_matter-log.md`。一个仓库承载多个案卷——不要为每个案卷另开一个项目。
3. 新建任务，在 Agent 预设中选择**专利模式**。
4. 描述任务，例如："读取本工作区的交底书，列出技术问题、发明构思、关键技术特征与技术效果。"

案卷文件夹与 `_matter-log.md` 是真源；工作台账本（`~/.dsh/workbench` 下的 SQLite）只保存元数据与 `workspace_path`。完整的首次上手流程见[专利快速开始](docs/user/guide/patent-quickstart.zh.md)；设计依据见 [ADR-001](docs/adr/ADR-001-matter-folder-index.zh.md)。

### 无界面（headless）运行

在环境变量中设置 `DEEPSEEK_API_KEY`（仓库根 `.env` 亦可），然后：

```sh
export DEEPSEEK_API_KEY=你的key   # 必需
pnpm dsh --profile headless "列出本工作区交底书的关键技术特征"
```

### 关于上游发行包

`npx @deepseek-ai/dsh web` 安装的是上游发行版，**不包含**本分支的专利或法律能力。专利功能需要从本仓库构建。

## 文档

| 文档 | 内容 |
|---|---|
| [专利快速开始](docs/user/guide/patent-quickstart.zh.md) | 专利工作的完整首次上手路径 |
| [专利模式设计](docs/patent-mode-design.md) | 预设、技能、门禁与 HITL 流程设计 |
| [工具目录](docs/tool-catalog.zh.md) | 全部专利/法律工具的参数与行为 |
| [Web UI 指南](docs/user/guide/index.zh.md) | 案卷工作台、预设、设置 |
| [ADR-001：案卷文件夹索引](docs/adr/ADR-001-matter-folder-index.zh.md) | 案卷文件夹为何是真源，台账本保存什么 |
| [架构文档](docs/architecture.zh.md) | Profile、bundle、插件与核心包表 |
| [开发指南](docs/development.zh.md) | 构建、测试分层、文档门禁；`pnpm run dev:web` 边改边建，`make help` 列出 Make target |
| [AGENTS.md](AGENTS.md) | 在本仓库工作的编码 agent 约定 |
| [安全说明](SAFETY.zh.md) | 实验性状态、沙箱限制、负责任使用 |
| [上游文档](https://deepseek-harness.github.io/deepseek-harness/) | 本分支所基于的 harness |

## 社区与支持

- Bug 与需求请提本仓库的 [Issues](https://github.com/xujian519/dsh-patent/issues)。
- 上游 DeepSeek Harness 的问题请走[上游 Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions)与 [Discord 社区](https://discord.gg/4MrtZUhpxg)；上游企微社区群与 [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题属上游生态。

## 联系作者

- 邮箱：[xujian519@gmail.com](mailto:xujian519@gmail.com)
- 微信：`ipactions`（专利律师老徐），或扫码添加：

<p align="center">
  <img src="assets/wechat-qrcode.jpeg" alt="微信二维码：专利律师老徐" width="220">
</p>

## 参与贡献

参见 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)。推送前，请按 [AGENTS.md](AGENTS.md) 运行与你的改动匹配的检查，例如 `pnpm run typecheck`、`pnpm run lint`、`pnpm run test`。

## 引用

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## 许可证

[MIT](LICENSE)

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
