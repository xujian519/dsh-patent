# Agent Note: Patent electronic filing conversion verification and delivery report

Status: implemented

[English](2026-12-19-patent-electronic-delivery-verification.md) | 中文

## Problem

自 2026 年 1 月 1 日起，国家知识产权局只接受 XML 格式的电子申请文件。申请文件出件链路已经产出正式 DOCX 与 v3 交付记录，但缺少受验证的方式来读取官方 WORD 转 XML 转换结果、与已批准草案和附图引用对照，以及在不提交的前提下报告电子交付三阶段状态。C1 还需要记录标准档案、允许差异与阻塞项，并决定是否实施原生 XML 输出。

## Decision

保留官方转换作为受支持路径，新增转换件回读与电子交付报告。C4 原生 XML 输出保持阻塞：已取得标准压缩包与转换工具资料，但本机为 macOS，没有 Windows/Word 环境运行官方转换工具并取得三套官方导出件及核对视图，不满足原生生成的前提；不新增原生序列化器或开关。

### Confirmed standard and C1 evidence

证据于 2026-12-19 取自国家知识产权局 2025-11-12 通知（2026-01-01 生效；附件《应当以XML格式上传提交的专利电子文件清单.pdf》，SHA-256 `54728d1b00ea83c6aa80ac9ad30241c37f9b188f0945755b95810305ceea9b25`，89,984 字节）、《专利电子申请数据规范（20240120全量）》压缩包（SHA-256 `feaccdfbd6c927593b2d3367439cc425f383e5303e99258ebeebfd54fe2696fd`，1,853,315 字节）以及 WORD转XML编辑器 `V4.3_2_20261125` 与手册 `V4.3_1_20251001`（手册 SHA-256 `c0ce1fc1c0253edceed0b7367d568d98b5c93bf63c40323f6ef82369b146683e`）。转换工具面向 Windows 10 及以上，配合 Microsoft Word 2013 及以上或 WPS 专业版 2015 及以上。

- 文件编码：`100001` 权利要求书、`100002` 说明书、`100003` 说明书附图、`100004` 说明书摘要。`100005` 已停用；摘要附图改为在请求书 `110101` 或 `120101` 的 `摘要附图/图号` 指定。
- 案卷包组织：`<code>/<code>.xml`，图片相对 XML 所在目录引用；`List.xml` 存在时校验，编辑器输出缺少 `List.xml` 时只记备注，实际导出件是否包含它仍需确认。
- 图片要求：DTD 声明 `jpg`、`tif`、`st33`、`st35`；办理系统优先 JPG、300 dpi、最多 30 MiB、不超过 165×245 毫米。本链路把 PNG 写入 DOCX，官方转换前以该 PNG 作为参考图。
- 字段映射声明于 [standard.ts](../../../../packages/patent/patent-filing/src/filing/electronic/standard.ts) 的 `ELECTRONIC_FIELD_MAPPINGS`：权利要求到 `cn-claims/claim`，发明名称到 `description/invention-title`，五部分到 `technical-field`、`background-art`、`disclosure`、`description-of-drawings`、`mode-for-invention`，附图到 `cn-drawings/figure`，摘要到 `cn-abstract/p`，摘要附图到 `110101/120101: 摘要附图/图号`。
- 允许差异声明于 `ELECTRONIC_ALLOWED_DIFFERENCES`：XML 声明/DOCTYPE/缩进、行内格式元素、与 `claim/@num` 一致的可选权项号文本前缀、段落 `num`/`id` 取值、图片改名并同步引用、同像素 PNG 转码、仅有像素比较证据时的 JPG/TIF 重编码，以及缺少 `List.xml` 只记备注不作内容差异。
- 三套标准一致的测试样包位于 [tests/fixtures/electronic-filing](../../../../packages/patent/patent-filing/tests/fixtures/electronic-filing)：`utility-model-two-figures`（四书、请求书 `120101`、两张 JPG）、`invention-figureless`（无 `100003`、无请求书）与 `invention-edited`（请求书 `110101`、表格与一张 JPG）。它们是内部测试夹具，不是官方导出证据。
- 阻塞项声明于 `ELECTRONIC_STANDARD_BLOCKERS`：官方导出件与核对视图（无 Windows/Word 主机）、转换工具平台、编辑器输出是否包含 `List.xml`、真实提交回执（验收不得提交真实申请）以及 C4 原生输出。

### Readback and comparison

[filing/electronic](../../../../packages/patent/patent-filing/src/filing/electronic/package.ts) 中的 `verifyElectronicFilingPackage` 是独立适配器：读取目录或 zip 时限制条目数与字节数并拒绝路径越界，剥离统一案卷包根目录，校验可选的 `List.xml`，从 DOCTYPE、`dtd-version` 或 `DTDVersion` 识别标准版本 1.0，拒绝已停用的 `100005`，解析 `100001`–`100004` 与可选的 `110101`/`120101`，问题定位到文件路径、XML 节点路径与行号。它把权利要求、发明名称、说明书五部分、段落、表格、列表、公式/图片对象、摘要段落、图号标签、图序、图片格式/尺寸与摘要附图指定与 `SpecDraft` 及参考图逐项对照。图片内容按字节相等、PNG 像素摘要，或随包 Pillow `compare_images.py`（JPG/TIF 重编码，部署容差为平均绝对差不超过 2、显著变化像素比例不超过 0.005）比较；缺少比较证据时报告 `not_assessed`，不归为相同。适配器不改写历史制品，只在显式调用时执行。

### Electronic delivery report

`buildElectronicDeliveryReport` 与 `verify_patent_electronic_delivery` 工具绑定标准、转换工具与版本、正式 DOCX 与 v3 交付记录摘要、案卷包摘要、逐图映射、官方核对视图摘要、人工结论以及可选的真实回执。三阶段分别显示为「正式成文完成」（v3 formal 记录、DOCX 摘要一致、验收通过、DOCX 主图参考可读）、「电子文件核对通过」（适配器通过、核对视图存在、人工结论已接受且绑定当前案卷包摘要、期望案卷包摘要一致）与「待人工提交」（除非给出带回执编号与收到时间的 `official-system` 回执，否则保持待人工提交）。重新转换会改变案卷包摘要并使旧人工结论失效；报告不执行提交，也不合成回执。

## Alternatives considered

**现在实施原生 XML 生成（C4）。** 否决理由：缺少三套官方导出件、官方导入验证及核对视图；受支持路径保持官方转换加回读与报告。

**不做草案对照直接信任转换结果。** 否决理由：摘要附图指定错误、正文变化、缺图、同名不同内容与图序问题会静默通过；对照可把每个差异定位到文件、节点与行。

**只凭元数据接受 JPG 重编码。** 否决理由：同尺寸替换图会被判为相同；必须有 Pillow 像素比较及部署容差，缺少比较时保持未测。

**把 PNG 作为官方案卷包图片格式接受。** 否决理由：已确认 DTD 只允许 `jpg`、`tif`、`st33`、`st35`；PNG 是本系统官方转换前产出的参考图格式。

**案卷包核对通过就记录已提交。** 否决理由：只有官方系统真实回执才能证明提交；否则报告停在「待人工提交」。

## Consequences

- 新增模型可见的 `verify_patent_electronic_delivery` 工具与库函数；`build_patent_filing` 与 `verify_patent_filing` 行为不变。
- 电子交付新源码文件达到 100% v8 覆盖，含反例单测与真实 Pillow 比较端到端测试；三套夹具是标准一致的内部测试包。
- 官方导出件、官方核对视图、真实提交回执与 C4 保持阻塞，并记录在标准档案与包 README 中。
