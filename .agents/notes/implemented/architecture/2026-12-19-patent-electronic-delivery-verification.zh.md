# Agent Note: Patent electronic filing conversion verification and delivery report

Status: implemented

[English](2026-12-19-patent-electronic-delivery-verification.md) | 中文

## Problem

自 2026 年 1 月 1 日起，国家知识产权局只接受 XML 格式的电子申请文件。申请文件出件链路已经产出正式 DOCX 与 v3 交付记录，但缺少受验证的方式来读取官方 WORD 转 XML 转换结果、与已批准草案和附图引用对照，以及在不提交的前提下报告电子交付三阶段状态。C1 还需要记录标准档案、允许差异与阻塞项，并决定是否实施原生 XML 输出。

## Decision

保留官方转换作为受支持路径，新增转换件回读与电子交付报告。C4 原生 XML 输出保持阻塞：现已取得数据标准、DTD/XSD、五书模板、手册、问答与编辑器输出规则，但本机为 macOS，没有 Windows/Word 环境运行官方转换工具、取得三套官方导出件及核对视图或验证官方导入，不满足原生生成的前提；不新增原生序列化器或开关。

### Confirmed standard and C1 evidence

证据于 2026-12-19 取自国家知识产权局 2025-11-12 通知（2026-01-01 生效；附件《应当以XML格式上传提交的专利电子文件清单.pdf》，SHA-256 `54728d1b00ea83c6aa80ac9ad30241c37f9b188f0945755b95810305ceea9b25`，89,984 字节）、《专利电子申请数据规范（20240120全量）》压缩包（SHA-256 `feaccdfbd6c927593b2d3367439cc425f383e5303e99258ebeebfd54fe2696fd`，1,853,315 字节）、《专利电子申请批量接口（20240120全量）》压缩包（SHA-256 `02c2b7252b031e9d7d92ef79f0e616f080f27250e0ebecbde5b548bfe6c05a54`，194,302 字节）、WORD转XML编辑器 `V4.3_2_20261125` 安装包（SHA-256 `c4e985a5a6d2da814aa88edee5421ef535c69b91d7fc74a1104b7bada45d2935`，406,097,789 字节）、其 Windows/WORD 手册 `V4.3_1_20251001`（SHA-256 `c0ce1fc1c0253edceed0b7367d568d98b5c93bf63c40323f6ef82369b146683e`）、Windows/WPS 手册（SHA-256 `487a50887144525bdf9fbf60d451f6ce471af77cd98d377839e617e22fa7c5c4`）、五书模板（SHA-256 `e52e39abec20f433c635e0586109465371ba7f5c144a01845e5dd49d04844c21`，38,647 字节）、模板操作说明（SHA-256 `e2cc1df6c7cfaf821662204f84eaa3549aa82ed901d659942346b323d23801a8`）、Word 文档格式建议（SHA-256 `397595ce88c9c3fd20a6d56a9b98ea70d9a02eadf8bdd3ad13f240642fffbbff`）、常见问题解答（SHA-256 `97fdff89e8ffebb9c674b75eeb569aff9e3e4630d64a6ce40104f8936d556aaf`）、复杂对象转换指导（SHA-256 `b5ab0bd4ae2490ddfcd38ca4f1b64ad81242efed8af92dc18d5bae39386d9d41`）以及 2023-06-02《关于规范提交专利电子申请的指引》。转换工具面向 Windows 10 及以上，配合 Microsoft Word 2013 及以上或 WPS 专业版 2015 及以上。

- 文件编码：`100001` 权利要求书、`100002` 说明书、`100003` 说明书附图、`100004` 说明书摘要。`100005` 已停用；摘要附图改为在请求书 `110101` 或 `120101` 的 `摘要附图/图号` 指定。
- 案卷包组织：扁平 `<code>/<code>.xml`，图片相对 XML 所在目录引用。对官方 `V4.3_2_20261125` 安装包内 `PatentTool.dll` 与 `WordToolKit.dll` 的静态核对显示，功能区“制作压缩包”“预览”“一键提交”均调用 `MakeZip_Click`，直接压缩输出目录且不包含 `List.xml`；`List.xml` 属于客户端/系统案卷包，存在时校验声明文件数、条目、DTDVersion、`WENJIANBZ` 文件名与 `XIANGDUILJ` 一致，以及包内每个 XML 文件均已声明。
- 同一官方二进制静态核对得到的输出规则：XML 声明、DOCTYPE `/dtdandxsl/cn-application-body-20080416.dtd`、`xml-stylesheet` 处理指令 `/dtdandxsl/showxml.xsl`、根元素 `lang="zh" country="CN"`、`p` 的 `id`/`num`/`Italic` 属性、`img` 的 `file`/`wi`/`he`/`top`/`left`/`img-content`/`img-format`/`orientation`/`inline` 属性，图片输出为 JPG 并按 `<code>_<n>.jpg` 命名，`wi`/`he` 向下取整为毫米。这是来自官方安装包的静态证据，不是 Windows 实际导出运行结果。
- 图片要求：DTD 声明 `jpg`、`tif`、`st33`、`st35`；2023 指引规定说明书附图为 JPEG/TIF、72–300 dpi、最多 30 MiB、不超过 165×245 毫米、TIF 压缩方式为 Group 4、像素范围 467.7×694.4 至 1948.8×2893.7、图号以文字形式表示且不包含在图片中，字符集为 GB18030-2022/2005。本链路把 PNG 写入 DOCX，官方转换前以该 PNG 作为参考图；编辑器将对象转为 300 dpi JPG。
- 字段映射声明于 [standard.ts](../../../../packages/patent/patent-filing/src/filing/electronic/standard.ts) 的 `ELECTRONIC_FIELD_MAPPINGS`：权利要求到 `cn-claims/claim`，发明名称到 `description/invention-title`，五部分到 `technical-field`、`background-art`、`disclosure`、`description-of-drawings`、`mode-for-invention`，附图到 `cn-drawings/figure`，摘要到 `cn-abstract/p`，摘要附图到 `110101/120101: 摘要附图/图号`。
- 允许差异声明于 `ELECTRONIC_ALLOWED_DIFFERENCES`：XML 声明/DOCTYPE/官方 stylesheet 处理指令/缩进、行内格式元素、与 `claim/@num` 一致的可选权项号文本前缀、段落 `num`/`id` 取值、官方 `img` 属性与 `<code>_<n>.jpg` 命名并在改名时同步引用、同像素 PNG 转码、仅有像素比较证据时的 JPG/TIF 重编码，以及编辑器案卷包缺少 `List.xml` 只记备注不作内容差异。
- 三套标准一致的测试样包位于 [tests/fixtures/electronic-filing](../../../../packages/patent/patent-filing/tests/fixtures/electronic-filing)：`utility-model-two-figures`（四书、请求书 `120101`、两张 JPG）、`invention-figureless`（无 `100003`、无请求书）与 `invention-edited`（请求书 `110101`、表格与一张 JPG）。它们是内部测试夹具，不是官方导出证据；测试另按官方二进制输出规则构造编辑器格式案卷包。
- 阻塞项声明于 `ELECTRONIC_STANDARD_BLOCKERS`：官方导出件与核对视图（无 Windows/Word 主机）、转换工具平台、真实提交回执（验收不得提交真实申请）以及 C4 原生输出。

### Readback and comparison

[filing/electronic](../../../../packages/patent/patent-filing/src/filing/electronic/package.ts) 中的 `verifyElectronicFilingPackage` 是独立适配器：读取目录或 zip 时限制条目数与字节数并拒绝路径越界，剥离统一案卷包根目录，校验可选的 `List.xml`（含包内 XML 完整性及 `WENJIANBZ`/`XIANGDUILJ` 文件名一致），从 DOCTYPE、`dtd-version` 或 `DTDVersion` 识别标准版本 1.0，拒绝已停用的 `100005`，解析 `100001`–`100004` 与可选的 `110101`/`120101`，问题定位到文件路径、XML 节点路径与行号。它把权利要求、发明名称、说明书五部分、段落、表格、列表、公式/图片对象、摘要段落、图号标签、图序、图片格式/尺寸与摘要附图指定与 `SpecDraft` 及参考图逐项对照。按官方问答问题 28，不同文件夹存在同名图片即拒绝（无论字节是否相同），因为预览会混用图片。图片内容按字节相等、PNG 像素摘要，或随包 Pillow `compare_images.py`（JPG/TIF 重编码，部署容差为平均绝对差不超过 2、显著变化像素比例不超过 0.005）比较；缺少比较证据时报告 `not_assessed`，不归为相同。适配器不改写历史制品，只在显式调用时执行。

### Electronic delivery report

`buildElectronicDeliveryReport` 与 `verify_patent_electronic_delivery` 工具绑定标准、转换工具与版本、正式 DOCX 与 v3 交付记录摘要、案卷包摘要、逐图映射、官方核对视图摘要、人工结论以及可选的真实回执。三阶段分别显示为「正式成文完成」（v3 formal 记录、DOCX 摘要一致、验收通过、DOCX 主图参考可读）、「电子文件核对通过」（适配器通过、核对视图存在、人工结论已接受且绑定当前案卷包摘要、期望案卷包摘要一致）与「待人工提交」（除非给出带回执编号与收到时间的 `official-system` 回执，否则保持待人工提交）。由于编辑器案卷包不含请求书，已接受并绑定当前案卷包摘要的人工结论可携带 `abstractFigureNumber`；与草案一致时只补足缺少请求书造成的 `abstract-figure-designation-unmeasured` 证据缺口，不会消除确定性不一致。重新转换会改变案卷包摘要并使旧人工结论失效；报告不执行提交，也不合成回执。

## Alternatives considered

**现在实施原生 XML 生成（C4）。** 否决理由：缺少三套官方导出件、官方导入验证及核对视图；受支持路径保持官方转换加回读与报告。

**不做草案对照直接信任转换结果。** 否决理由：摘要附图指定错误、正文变化、缺图、同名不同内容与图序问题会静默通过；对照可把每个差异定位到文件、节点与行。

**只凭元数据接受 JPG 重编码。** 否决理由：同尺寸替换图会被判为相同；必须有 Pillow 像素比较及部署容差，缺少比较时保持未测。

**把 PNG 作为官方案卷包图片格式接受。** 否决理由：已确认 DTD 只允许 `jpg`、`tif`、`st33`、`st35`；PNG 是本系统官方转换前产出的参考图格式。

**案卷包核对通过就记录已提交。** 否决理由：只有官方系统真实回执才能证明提交；否则报告停在「待人工提交」。

**同名图片字节一致就允许放在不同文件夹。** 否决理由：官方问答问题 28 要求同一案件各文件夹中图片名称保持唯一；即使另一文件夹存在相同字节的图片，预览仍可能混用。

**用通用人工签认消除未测的摘要附图指定。** 否决理由：这属于笼统签认；已接受的人工结论必须携带与草案一致的 `abstractFigureNumber` 并绑定当前案卷包摘要。

## Consequences

- 新增模型可见的 `verify_patent_electronic_delivery` 工具与库函数；`build_patent_filing` 与 `verify_patent_filing` 行为不变。工具入参新增可选 `review_abstract_figure_number`。
- 电子交付新源码文件达到 100% v8 覆盖，含反例单测与真实 Pillow 比较端到端测试；三套夹具是标准一致的内部测试包，另有测试覆盖不含 `List.xml` 的官方编辑器案卷包布局。
- 跨文件夹同名图片现在阻断，`List.xml` 条目核对包内 XML 完整性与文件名一致，已接受的人工结论只补足缺少请求书造成的摘要附图证据缺口。
- 官方导出件、官方核对视图、真实提交回执与 C4 保持阻塞，并记录在标准档案与包 README 中。
