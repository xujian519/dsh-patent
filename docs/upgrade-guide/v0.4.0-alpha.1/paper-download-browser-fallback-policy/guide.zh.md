---
kind: upgrade-guide
description: "`paper_download` 打开记录页前要求页面提取器声明 `enforcesPrivateNetworkPolicy`，因此随包发布的 `EgoExtractor` 兜底默认禁用。"
---

# `paper_download` 浏览器兜底需要执行私网策略的提取器

[English](guide.md) | 中文

## 变更

`paper_download` 会校验每个直接下载 URI 与重定向跳点，解析每个主机名，分类每条 IPv4 与 IPv6 解析结果，并把获批地址固定到该跳点的连接。当已配置的出站代理需要转发主机名时，守卫型传输会拒绝该请求，因为代理会在固定地址之外独立解析该主机名；经校验的公网 IP 字面量请求仍可使用代理路由。当直接 PDF 链接缺失或直链请求失败时，工具此前会经随包发布的 `EgoExtractor` 打开记录页提取 PDF 链接。

浏览器兜底现在要求两个条件：记录页通过同一 URL 守卫，且已配置的 `PageExtractor` 设置 `enforcesPrivateNetworkPolicy: true`。随包发布的 `EgoExtractor` 无法在初始页面、重定向、子资源和已解析连接上拒绝非公网目标，因此未声明该能力。默认配置下，`paper_download` 现在会以 `browser extraction disabled` 失败结束，不再打开记录页。

## 迁移

1. 确认连接器元数据直接向 `paper_download` 提供 PDF 链接；直链下载无需浏览器提取，继续工作。
2. 如果部署依赖记录页兜底，请通过 `createPaperDownloadTool` 的 `PaperDownloadDeps` 的 `extractor` 字段注入提取器（同时提供必填的 `registry`），其浏览器运行环境须在初始页面、每次重定向、每个子资源与每次已解析连接上执行私网策略，并在该提取器上设置 `enforcesPrivateNetworkPolicy: true`。
3. 不要在为 `EgoExtractor` 或 `BrowserUseExtractor` 加的包装上设置该标志；这些运行环境不会执行该策略。
4. 用直链失败的调用验证：执行策略的提取器能提取 PDF 链接，否则调用会报告明确的失败。
