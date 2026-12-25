---
description: "用于预览与打印弹窗的浏览器安全静态 HTML 文档准备：移除活动内容、表单、框架、媒体、链接与外部资源，再把限制性 CSP 放到 head 最前。"
kind: "package-library"
---

# dsh-util-static-html

[English](README.md) | 中文

## 概述

供侧栏文档预览与文档工作室浏览器打印回退共享的浏览器安全静态 HTML 准备。`createStaticHtmlDocument` 接收成品文件中的完整 HTML 文档，返回移除脚本、事件处理属性、表单、控件、框架、媒体、链接与外部资源 URL 的独立文档，同时保留行内样式与 `data:` 图片。`STATIC_HTML_POLICY` 是写进 `<head>` 最前的 CSP，使浏览器渲染结果时不执行脚本也不加载网络资源。该包不提供 Cordis service、插件入口或运行时状态。

## 目录

- [静态文档准备](#static-document-preparation)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="static-document-preparation"></a>
## 静态文档准备

`createStaticHtmlDocument(source)` 以整文档模式用包内禁用标签与属性配置运行 DOMPurify，重新解析清理后的标记，把带 URL 的属性过滤为 `data:` 资源或本地 `#` 片段，去掉 CSS `@import` 规则并把非本地 `url()` 资源替换为 `none`，最后在 `<head>` 前插入一个 CSP `meta` 元素。`STATIC_HTML_POLICY` 只允许行内样式与 `data:` 样式的字体、媒体与图片，同时禁止脚本、连接、框架、表单与 base URL。实现位于 [`src/index.ts`](src/index.ts)。

侧栏静态 HTML 预览与 `StudioView.printHtmlDocument` 都调用 `createStaticHtmlDocument`；功能包不得复制该策略，也不得导入另一个功能包的清理器。

-----

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **CSS 清理基于文本**——`@import` 与非本地 `url()` 引用由正则移除，限制性 CSP 负责拦截过滤规则未识别的 CSS 写法带来的网络请求。
- **交互式 HTML 失去行为**——脚本、表单控件、框架与外部资源会被有意移除；需要脚本布局或远端资源的文档应在打印前先导出为 PDF。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
