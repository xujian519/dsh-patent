/**
 * CNIPA XML 电子申请标准档案：已核实的标准版本、文件编码、图片要求、字段映射、
 * 允许差异与当前阻塞项。
 *
 * 当前数据来自 2025-11-12《国家知识产权局关于全面实施以可扩展标记语言格式提交
 * 专利电子文件相关事宜的通知》及其附件、专利电子申请数据规范（20240120 全量）、
 * WORD 转 XML 编辑器 V4.3_2_20261125 安装包/手册/五书模板/常见问题解答，以及
 * 2023-06-02《关于规范提交专利电子申请的指引》。适配器只读取此档案声明的版本与
 * 结构，不猜测未知节点或图片编码；官方编辑器输出规则来自对官方安装包内
 * PatentTool.dll 与 WordToolKit.dll 的静态核对，未在 Windows 上实际执行转换。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/standard
 */

/** 已确认的电子申请数据标准版本；未知版本拒绝读取。 */
export const ELECTRONIC_FILING_STANDARD_VERSION = '1.0' as const

/** 本适配器识别的数据标准标识。 */
export const ELECTRONIC_FILING_STANDARD_ID = 'cnipa-xml-20240120'

/** 官方 DTD 文件名（DOCTYPE 中 SYSTEM 路径的末段）。 */
export const ELECTRONIC_FILING_DTD = 'cn-application-body-20080416.dtd'

/** 官方文件编码到书名的映射；优先覆盖 100001–100004。 */
export const ELECTRONIC_FILING_BOOKS = [
  { code: '100001', name: '权利要求书', section: 'cn-claims' },
  { code: '100002', name: '说明书', section: 'description' },
  { code: '100003', name: '说明书附图', section: 'cn-drawings' },
  { code: '100004', name: '说明书摘要', section: 'cn-abstract' },
] as const

/** 可以作为摘要附图指定载体的请求书编码。 */
export const ELECTRONIC_FILING_REQUEST_BOOKS = ['110101', '120101'] as const

/** 已停用的单独摘要附图文件编码。 */
export const ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK = '100005' as const

/** 电子申请标准档案。 */
export const ELECTRONIC_FILING_STANDARD = {
  id: ELECTRONIC_FILING_STANDARD_ID,
  version: ELECTRONIC_FILING_STANDARD_VERSION,
  dtd: ELECTRONIC_FILING_DTD,
  /** 标准获取日期与核实来源。 */
  evidence: {
    acquiredAt: '2026-12-19',
    notice: {
      title: '国家知识产权局关于全面实施以可扩展标记语言格式提交专利电子文件相关事宜的通知',
      publishedAt: '2025-11-12',
      effectiveAt: '2026-01-01',
      url: 'https://www.cnipa.gov.cn/art/2025/11/12/art_75_202551.html',
      attachmentName: '应当以XML格式上传提交的专利电子文件清单.pdf',
      attachmentSha256: '54728d1b00ea83c6aa80ac9ad30241c37f9b188f0945755b95810305ceea9b25',
      attachmentBytes: 89984,
    },
    dataStandard: {
      name: '专利电子申请数据规范（20240120全量）',
      url: 'https://resources.cponline.cnipa.gov.cn/resources/zlywbl_user/2024/01/17/14/zip/13b3a2216758ffa70ab2b249c9a46995.zip',
      sha256: 'feaccdfbd6c927593b2d3367439cc425f383e5303e99258ebeebfd54fe2696fd',
      bytes: 1853315,
    },
    converter: {
      name: 'WORD转XML编辑器',
      version: 'V4.3_2_20261125',
      manualVersion: 'V4.3_1_20251001',
      installerUrl: 'https://download-cdn.cponline.cnipa.gov.cn/download/tools/word%E8%BD%ACxml%E7%BC%96%E8%BE%91%E5%99%A8_%E5%AE%89%E8%A3%85%E5%8C%85_2026.11.25.zip',
      installerSha256: 'c4e985a5a6d2da814aa88edee5421ef535c69b91d7fc74a1104b7bada45d2935',
      installerBytes: 406097789,
      manualSha256: 'c0ce1fc1c0253edceed0b7367d568d98b5c93bf63c40323f6ef82369b146683e',
      wpsManualSha256: '487a50887144525bdf9fbf60d451f6ce471af77cd98d377839e617e22fa7c5c4',
      faqSha256: '97fdff89e8ffebb9c674b75eeb569aff9e3e4630d64a6ce40104f8936d556aaf',
      templateSha256: 'e52e39abec20f433c635e0586109465371ba7f5c144a01845e5dd49d04844c21',
      templateGuideSha256: 'e2cc1df6c7cfaf821662204f84eaa3549aa82ed901d659942346b323d23801a8',
      formatAdviceSha256: '397595ce88c9c3fd20a6d56a9b98ea70d9a02eadf8bdd3ad13f240642fffbbff',
      complexObjectsGuideSha256: 'b5ab0bd4ae2490ddfcd38ca4f1b64ad81242efed8af92dc18d5bae39386d9d41',
      platforms: ['Windows 10 及以上', 'Microsoft Word 2013 及以上', 'WPS 专业版 2015 及以上'],
    },
    formatGuidance: {
      title: '关于规范提交专利电子申请的指引',
      publishedAt: '2023-06-02',
      url: 'https://cponline.cnipa.gov.cn/GzfwYwblGlwhTMVC/GzfwYwblGlwhT/selectQjById?weihuRid=256&yewubt=XML',
    },
    batchInterface: {
      name: '专利电子申请批量接口（20240120全量）',
      sha256: '02c2b7252b031e9d7d92ef79f0e616f080f27250e0ebecbde5b548bfe6c05a54',
      bytes: 194302,
    },
  },
  /** 案卷包组织：每个文件编码一个目录，目录内为 `<code>.xml` 与相对引用图片。 */
  package: {
    xmlPath: '<code>/<code>.xml',
    listFile: 'List.xml',
    listFileOptionalForEditorPackage: true,
    editorArchiveContainsListFile: false,
    imageFileRelativeToXmlDirectory: true,
    flatArchiveRoot: true,
    crossFolderImageNamesUnique: true,
  },
  /** 官方编辑器 V4.3_2_20261125 的输出规则（安装包静态核对，2026-12-19）。 */
  editorOutput: {
    archiveRoot: 'flat',
    xmlDeclaration: true,
    doctype: '<!DOCTYPE cn-application-body SYSTEM "/dtdandxsl/cn-application-body-20080416.dtd">',
    stylesheetPi: '<?xml-stylesheet type="text/xsl" href="/dtdandxsl/showxml.xsl"?>',
    rootAttributes: { lang: 'zh', country: 'CN' },
    paragraphAttributes: ['id', 'num', 'Italic'],
    imageAttributes: ['file', 'wi', 'he', 'top', 'left', 'img-content', 'img-format', 'orientation', 'inline'],
    imageFormat: 'jpg',
    imageFileNaming: '<code>_<n>.jpg',
    listFileInEditorArchive: false,
  },
  /** 图片要求：官方 DTD 的 img-format 枚举与办理系统上传约束。 */
  images: {
    declaredFormats: ['jpg', 'tif', 'st33', 'st35'],
    filingFormats: ['jpg', 'tif'],
    preferredFormat: 'jpg',
    maxBytes: 30 * 1024 * 1024,
    minDpi: 72,
    maxDpi: 300,
    sourceDpi: 300,
    maxWidthMm: 165,
    maxHeightMm: 245,
    minPixelSize: { width: 467.7, height: 694.4 },
    maxPixelSize: { width: 1948.8, height: 2893.7 },
    tifCompression: 'Group 4',
    charset: 'GB18030-2022',
    figureNumberInImage: false,
    /** 官方 JPG 重编码内容比较容差：部署内控口径，不是法定值。 */
    contentTolerance: { meanAbsDiffMax: 2, changedPixelFractionMax: 0.005 },
    /** 本系统成文产物把 SVG 栅格化为 PNG 写入 DOCX，再由官方工具转换。 */
    documentOutputFormat: 'png',
  },
  /** 摘要附图改为在请求书指定图号，不再单独接收。 */
  abstractFigure: {
    requestBooks: ELECTRONIC_FILING_REQUEST_BOOKS,
    path: '摘要附图/图号',
    separateBookRetired: ELECTRONIC_FILING_RETIRED_ABSTRACT_BOOK,
  },
} as const

/** 草案字段到官方 XML 节点的映射表。 */
export const ELECTRONIC_FIELD_MAPPINGS = [
  { draft: 'draft.claims[i]', xml: '100001: cn-claims/claim[@num=i+1]/claim-text' },
  { draft: 'draft.meta.title', xml: '100002: description/invention-title' },
  { draft: 'draft.sections.technicalField', xml: '100002: description/technical-field' },
  { draft: 'draft.sections.background', xml: '100002: description/background-art' },
  { draft: 'draft.sections.summary', xml: '100002: description/disclosure' },
  { draft: 'draft.sections.drawingDescriptions', xml: '100002: description/description-of-drawings' },
  { draft: 'draft.sections.embodiment', xml: '100002: description/mode-for-invention' },
  { draft: 'draft.figureFiles[i]', xml: '100003: cn-drawings/figure[@num=i+1]/img' },
  { draft: 'draft.abstract[i]', xml: '100004: cn-abstract/p[@num=i+1]' },
  { draft: 'draft.abstractFigure', xml: '110101/120101: 摘要附图/图号' },
] as const

/** 经标准或工具手册允许的差异；未列入的差异一律按未知差异报告。 */
export const ELECTRONIC_ALLOWED_DIFFERENCES = [
  'XML 声明、DOCTYPE、官方 xml-stylesheet 处理指令、缩进与元素间空白差异不改变内容。',
  '行内格式元素（b/i/u/sup/sub/br）只比较文本，不比较字体样式。',
  '官方编辑器可能把权利要求项号写入文本前缀（与 claim/@num 一致），比较前剥离该前缀。',
  '段落 num 与 id 的编号值只要求存在且不重复，不要求与草案段落序号逐字一致。',
  '官方编辑器输出 img 的 file/wi/he/top/left/img-content/img-format/orientation/inline 属性，并按 <code>_<n>.jpg 命名图片；文件改名后同步更新 img/@file 且内容核对通过时允许。',
  '官方编辑器把对象转为 JPG（转换对象为 300 dpi）并写入 img-format="jpg"；PNG 参考图与 JPG 转码结果由像素内容比较器核对。',
  'PNG 参考图被重新编码为同像素 PNG 时允许（按规范化像素摘要核对）。',
  'JPG/TIF 重编码需经像素内容比较器确认；没有比较证据时记为未测，不按相同处理。',
  '官方编辑器的制作压缩包、预览与一键提交不包含 List.xml（由客户端或办理系统上传时生成）；缺少时记备注，不当作内容差异。',
  'List.xml 存在时（客户端或办理系统案卷包），其文件条目、DTDVersion 与包内 XML 文件逐一核对。',
] as const

/** C1–C4 当前阻塞项；未取得官方导出件前不得宣称已通过官方工具回读。 */
export const ELECTRONIC_STANDARD_BLOCKERS = [
  {
    id: 'official-export-samples',
    status: 'blocked',
    reason: '2026-12-19 已从官网取得数据标准、五书模板、手册、问答与编辑器安装包，但开发主机为 macOS，没有 Windows 10/Word 环境实际运行编辑器；尚未取得三套官方实际导出件与官方核对视图。',
  },
  {
    id: 'converter-platform',
    status: 'blocked',
    reason: '官方转换工具仅支持 Windows 10 及以上与 Microsoft Word 2013+/WPS 专业版 2015+，本机不能执行。',
  },
  {
    id: 'real-submission-receipt',
    status: 'blocked',
    reason: '验收不得提交真实申请；没有真实回执时电子交付报告只能停在待人工提交。',
  },
  {
    id: 'native-output-c4',
    status: 'blocked',
    reason: '数据标准、DTD/XSD、五书模板与编辑器输出规则已核实，但未用官方工具导入验证三套样例，也未取得官方导出件与核对视图，不启用原生 XML 输出。',
  },
] as const
