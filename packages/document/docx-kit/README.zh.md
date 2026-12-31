---
description: "仅用 Node 标准库完成 Markdown 转 DOCX 与 DOCX 转纯文本：六级标题、段落、无序列表、表格、围栏代码块，以及行内加粗与等宽；可恢复的解析失败以结构化问题返回。"
kind: "package-reference"
---

# @deepseek-ai/dsh-docx-kit

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-docx-kit` 把 Markdown 渲染为 DOCX 包，也把 DOCX 包投影回可见文本。`renderDocx` 接受六级标题、段落、列表项、管道表格、围栏代码块及行内加粗与等宽；`extractDocxText` 在调用方读取预算内返回可见正文、页眉、页脚与已引用注释文本并保留标题层级，同时解析命名空间、接受修订、隐藏 run、符号、Office Math、表格网格、编号与受支持的 altChunk 内容。两个方向都使用基于 `node:zlib` 的 ZIP 与 XML 读写，畸形输入以 `problems` 返回；本包不向 Cordis 组合注册任何内容。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

[`@deepseek-ai/dsh-doc-template`](../doc-template/README.zh.md) 消费本包以渲染 DOCX，[`@deepseek-ai/dsh-document-deliver`](../document-deliver/README.zh.md) 消费本包以提取 DOCX 文本。它是作者 Go 项目 DOCX 渲染器与读取器的 TypeScript 重写；当某个消费方必须在不依赖 Office 库、也不起外部进程的前提下产出 DOCX 字节或读取 DOCX 文本时，就用它。

### 入口

```ts
import { extractDocxText, renderDocx } from '@deepseek-ai/dsh-docx-kit'

const bytes = renderDocx('# 标题\n\n正文**加粗**', { title: '交付件' })
const { text, problems } = extractDocxText(bytes, { maxArchiveEntries: 10_000, maxUncompressedBytes: 64 * 1024 * 1024 })
```

`renderDocx` 返回包字节，仅当部件名无法写入时才抛。`extractDocxText` 总会返回：`text` 为全部投影行以空行相连，`sections` 逐行给出同一批行及其标题层级，`problems` 逐项点名归档或部件的失败，从 `not-a-zip` 到 `too-large`、`malformed-xml`、`invalid-encoding`、`invalid-reference`、`invalid-structure`、`unsupported-content`、`no-text`。可选第三参数 `{ includeHidden: true }` 会包含标记为隐藏（`w:vanish`）的 run；默认是可见视图。

读取预算为必填参数而非缺省值：一条 deflate 流能把小文件膨胀上千倍，不设界的读取器会把有界的输入变成任意大小的分配。超出任一预算的归档以 `too-large` 报出并整条剔除，绝不截断。

`renderDocx` 会丢掉 XML 1.0 禁止的字符——除制表符、换行与回车以外的 C0 控制符，以及 U+FFFE 与 U+FFFF——并转义五个预定义实体。含汉字、假名或谚文的 run 把 `Noto Sans CJK SC` 标为 `w:eastAsia`。部件名不是恰好 `word/document.xml` 的，不算正文。XML 扫描器的读取端会把格式错误的属性写法、重复属性、未闭合引号以及 XML 1.0 之外的数字字符引用报为 `malformed-xml`，同时允许属性值引号内出现 `>`。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部细节 —— 点击展开</summary>

两个方向共用 ZIP 容器与 XML 扫描器，因此下表每一行都可从任一个入口到达。

| 模块 | 职责 |
| --- | --- |
| `src/types.ts` | 共享词汇：块模型、文本投影、问题码与部件名。 |
| `src/xml.ts` | XML 扫描器、元素树，以及实体转义与解码。 |
| `src/zip.ts` | 建立在 `node:zlib` 之上的 ZIP 读写，含 CRC-32 校验、逐条目问题与调用方给出的读取预算。 |
| `src/markdown.ts` | `parseMarkdown` 与 `parseInline`：源行转块模型。 |
| `src/ooxml.ts` | `word/document.xml` 片段与另外两个包部件。 |
| `src/docx-write.ts` | `renderDocx`：块模型转片段再转完整包。 |
| `src/docx-read.ts` | `extractDocxText`：包转行、区块与问题。 |
| `src/docx-xml.ts` | 命名空间常量、严格部件解析与 Markup Compatibility 分支选择。 |
| `src/docx-styles.ts` | 隐藏 run 继承与段落编号的样式链解析。 |
| `src/docx-numbering.ts` | 编号定义、计数器、覆盖与前缀渲染。 |
| `src/docx-relationships.ts` | OPC 关系解析与包内目标解析。 |
| `src/docx-symbols.ts` | `w:sym` 的 Symbol/Wingdings 字形映射。 |
| `src/docx-math.ts` | 迭代式 Office Math 线性化。 |
| `src/docx-altchunk.ts` | altChunk 的 HTML、RTF 与纯文本可见文本提取。 |

读取方向的投影规则完整写在 `src/docx-read.ts` 的模块 JSDoc 上：一个段落投影为一行可见 run 内容；标题行按层级带 `#` 前缀；表格行把单元格映射到网格列后以 ` | ` 相连；编号段落带上渲染前缀；页眉、正文、已引用注释与页脚按此顺序投影，并带各自标记行（`[页眉]`、`[脚注]`、`[尾注]`、`[页脚]`）。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [document 分组](../README.zh.md) —— 本分组的兄弟包。
- [Office 转换](../../../docs/subsystems/office-kit.zh.md) —— Office 文件的 Host 侧转换路径。
- [包分组](../../README.zh.md) —— 各分组的职责。

-----

<a id="model-experience"></a>
## 模型体验

### 由消费方渲染的文档文本

#### 模型所见

本包不注册提示词段落、工具 schema 或会话事件。向模型暴露任一方向的消费方拥有模型可见文本，无论那是渲染出的 `.docx` 路径还是 `extractDocxText` 的投影；本包提供这些文本，以及消费方可转述的 `problems`。

#### Token 影响

本包本身为零：库不向请求加入任何定义、提示词段落或结果文本。只有消费方工具自己的 schema 与结果才占用 token。

#### KV Cache 影响

无：本包不向 provider 发送任何内容，也不改动任何请求前缀。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **Markdown 子集有意保持窄** —— 有序列表、引用块、分隔线、链接与图片都不被识别：这些行会作为普通段落文本，因此使用它们的文档会缺少那些结构而非报错。
- **管道表格按未转义的竖线切分** —— `\|` 是单元格内的字面竖线。只有紧跟表头的那一行分隔行会被丢掉；其后的破折号行仍是数据行。
- **围栏代码保留文本、不保留围栏** —— 围栏内的行按原样渲染为等宽段落，样例里的 `#`、`|` 与 `**` 不会变成标题、表格或加粗；信息串与围栏标记本身不渲染，文本投影也不会还原它们。
- **文本投影不是 Markdown 往返** —— 加粗与等宽是 run 属性而非文本，其标记不会被还原；列表项投影为它自身的项目符号字符，表格行投影为以空行相隔的多行，再渲染时会被读成多个单行表格。
- **标题层级来自两个属性** —— `w:pStyle` 名为 `HeadingN` 或本地化的数字形式，否则取行内的 `w:outlineLvl`（自 0 起算）；两者皆无的段落即正文段落，且命名了层级的样式优先于大纲级别。
- **XML 部件严格按 UTF-8 解码** —— 非法字节报 `invalid-encoding`；声明 UTF-8 标志的 ZIP 名称严格解码，遗留名称按 CP437 解码，UTF-16 的 document 部件会被拒绝。
- **ZIP64 归档报 `unsupported-archive`** —— 超出 32 位长度与偏移字段的条目数据与归档不在范围内。
- **读取预算约束的是内存而非工作量** —— 在预算内的归档仍同步解压，调用方的进程会在整个解压期间阻塞，取消信号到不了这里。
- **单元格内嵌套的表格只贡献文本** —— 其段落并入单元格文本，行与单元格分隔符不投影。
- **页眉页脚按名称前缀选取** —— 任何 `word/header*.xml` 或 `word/footer*.xml` 部件都按归档顺序投影，包括 `word/headerStyles.xml` 这样的部件。
- **批注、图片、域与自定义脚注标记不投影** —— 已引用的脚注与尾注按首次引用顺序编号；接受修订视图排除删除与移走内容，`w:vanish` 隐藏 run 默认排除。
- **符号映射是固定表** —— 常见 Symbol 与 Wingdings 字形映射为 Unicode；其他字体或码位报 `unsupported-content`，不会静默消失。
- **Office Math 使用线性文本** —— OMML 分数、上下标、根式、定界符、n 元运算符、函数、极限与矩阵转为可读线性记法；复杂结构降级为子节点文本。
- **altChunk 支持 HTML、RTF 与纯文本** —— 不支持的嵌入格式、外部目标与损坏关系会报问题；嵌入内容从不执行或抓取。
- **Markup Compatibility 理解核心 WordprocessingML 与 Math** —— 要求不支持扩展命名空间的 `mc:Choice` 回退到 `mc:Fallback`；缺失可用分支时跳过。
- **消费方插件负责文件路径与授权** —— [`@deepseek-ai/dsh-doc-template`](../doc-template/README.zh.md) 传入字节上限并拥有输出路径；[`@deepseek-ai/dsh-document-deliver`](../document-deliver/README.zh.md) 传入读取预算并拥有提取的文本。

<a id="dev-note"></a>
### 开发备注

本包是 MIT 许可的 Go 项目 Mady 两个文件的重写：写方向来自 `domains/doctmpl/renderer_docx.go`，读方向来自 `knowledge/fileindex/reader_docx.go`。有意差异记录在触及这些行为的模块 JSDoc 上：写入端把长度写进本地文件头而不写数据描述符，并使用固定的 DOS 时间戳，使相同输入字节产生相同输出；读取端返回结构化问题，而上游 Go 读取器返回空文本与 `Confidence` 字段。

本包不发布 invariant 伴生组件：本包不持有持久状态与事件，每个导出都是针对调用方自有字节的纯函数。
