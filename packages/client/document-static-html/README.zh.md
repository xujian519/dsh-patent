---
description: "用于预览与打印的浏览器服务：把不可信 HTML 准备为带限制性 CSP 的惰性静态文档。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-document-static-html

[English](README.md) | 中文

## 概述

这个浏览器服务为侧栏静态预览与文档工作室浏览器打印回退准备完整 HTML 文档。它移除脚本、事件处理属性、表单、框架、模板、媒体、链接与外部资源 URL，剥离 CSS 的 `@import` 与外部 `url()` 引用，并把只允许 `data:` 资源的限制性 CSP 放到文档头最前，同时保留行内样式与 `data:` 图片。消费方注入 `documentStaticHtml` 并调用 `sanitize(source)`。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在注入 `documentStaticHtml` 的消费方之前挂载客户端插件。`ctx.documentStaticHtml.sanitize(source)` 接收一段完整 HTML 文档文本，返回头部以 CSP 策略开头的独立静态 HTML 文档。它移除活动元素、表单与控件、框架、模板、媒体、动画元素、链接、`srcset`、非 `data:` 资源属性、外部 CSS `@import` 与非本地 CSS `url()` 资源。行内样式以及 `data:` 图片、字体与媒体会保留。

```yaml
- id: document-static-html
  name: '@deepseek-ai/dsh-client-document-static-html'
```

该服务没有配置字段。它依赖 DOMPurify 与浏览器的 DOMParser，因此只在客户端运行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本服务只为预览与打印消费方准备浏览器侧静态 HTML，不贡献模型输入。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **CSS 清理基于文本**——CSS `@import` 与非本地 `url()` 引用由正则移除，限制性 CSP 拦截过滤规则未识别的 CSS 写法带来的网络请求。
- **交互式 HTML 失去行为**——脚本、表单控件、框架、模板与外部资源会被有意移除；需要脚本布局或远端资源的文档应在打印前先导出为 PDF。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
