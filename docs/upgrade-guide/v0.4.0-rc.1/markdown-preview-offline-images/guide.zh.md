---
kind: upgrade-guide
description: "只读 Markdown 文档预览默认阻止作者书写的远程图片，除非启用 markdown.allowRemoteImages。"
---

# Markdown 文档预览默认阻止远程图片

[English](guide.md) | 中文

## 变更

`ui-sidebar-documentpreview` 的 Markdown 渲染器现在默认只加载经已鉴权 `/api/file` 路由重写的图片和内联 `data:image/...` 图片。作者书写的 `http://`、`https://`、协议相对与 localhost 图片目标会显示为惰性 alt 文本，不再发起网络请求。`MarkdownText` 渲染的助手/聊天 Markdown 保持允许作者书写 HTTP(S) 图片的既有默认值。

## 迁移

1. 如果部署需要在文档预览中加载远程图片，在 profile 配置的 `ui-sidebar-documentpreview` 条目上设置 `markdown.allowRemoteImages: true`；默认值为 `false`。
2. 本地图片继续使用工作区相对路径或绝对路径，以便经已鉴权 `/api/file` 路由重写；内联 `data:image/...` 图片无需远程请求仍会渲染。
3. 用包含远程图片的 Markdown 文件确认：未启用时不会发出网络请求并显示 alt 文本；启用后图片正常加载。
