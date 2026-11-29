# Agent Note: 上游 dsh-v0.2.3-alpha.3 同步

Status: implemented

[English](2026-11-29-upstream-dsh-v0.2.3-alpha.3-sync.md) | 中文

## 问题

上游于 2026-11-28 发布 `dsh-v0.2.3-alpha.3`，距 fork 的 `dsh-v0.2.3-alpha.2` 基线有 1150 个提交、6033 个文件变更。这是功能发布而非版本对齐：Client 升级到 React 19，工具执行器包被 `tool-registry-native` 与 `tool-registry-ptc` 取代，`ctx.tools` 要求组合中挂载根注册表，`tool-office` 更名为 `tool-document`，并新增 IM 宿主、语音、共享纹理、环境与连接器包；Client 包改为从 `/client` 子路径导入。

fork 自带专利、法律、法规、文档、自演化、视频、图像、Synapse 与品牌包，它们组合这些 seam。共享 seam 上的每处冲突背后都有可用的 fork 消费方；工具注册表的变化也使只挂载 `ToolRuntime` 的测试组合失效。

## 决策

- **一次内容合并单向 merge-forward，PR 以 merge commit 落地。** 合并基是 alpha.2 标签，alpha.3 标签保持可达，下一次发布无需修复祖先关系。
- **采用上游的包重组与运行时规则。** `tool-executor-native`/`tool-executor-ptc` 改为 `tool-registry-native`/`tool-registry-ptc`，`tool-office` 改为 `tool-document`；所有查询 `ctx.tools` 的测试与夹具组合都挂载根注册表。fork 预设与快照 profile 以顶层补丁修改基础行，不再插入重复的 `agent-preset-registry` 条目。
- **保留 fork 自有包及其行为。** 专利、法律、法规、文档、自演化、视频、桌面桥与品牌层保留；它们的导入迁移到 `/client`，测试改用新的注册表根与 `projectToolSchema`。
- **重命名 fork 的可选 IM bundle。** 上游把 `@deepseek-ai/dsh-im` 用于 IM 宿主；fork 的静态 `@xmanrui/dsh-im` 补丁载体改名为 `@deepseek-ai/dsh-im-xmanrui-bundle`，两者并存。
- **整个工作区前移到 `0.2.3-alpha.3` 与 React 19。** 根与全部 fork 清单跟随发布；六个仍固定 React 18 的 fork Client 包升级到 19.3.1。
- **重新确认四个承载消息的持久化根。** 合并把 fork 历史与上游记录在 `event:agent/inbox/spliced`、`event:developer/message`、`event:session/title-llm-request`、`event:user/message` 上重新串联；alpha.1 同步记录就地更新为当前树，并记为同版本决策。
- **重录生成基线，不手工编辑。** ACP 握手、会话快照、Client 槽位目录、配置/工具/持久化目录、工具包清单、翻译配对、预设差异、重复代码与技术债计数都由各自的所有者重新生成。

## 考虑过的替代方案

- **跳过该发布，停留在 alpha.2。** 否决：React 19、工具注册表拆分与 `/client` 导入规则是后续每个发布的基础，fork 包会进一步偏离它们消费的 seam。
- **让两个 IM 包共用 `@deepseek-ai/dsh-im` 名称。** 否决：工作区解析拒绝重名包，生成的 tsconfig 别名也无法区分同一名称的两个目录。
- **只在生产组合挂载原生注册表。** 否决：`ctx.tools` 现在没有选定根就会显式失败，数百个查询它的 fork 测试必须组合根，才能验证与部署相同的规则。
- **把持久化分叉留到下一次同步。** 否决：`verify-persistence-changes` 拒绝两条具有相同前驱的记录，合并后的树需要一份对实际携带的消息来源的线性确认。

## 后果

fork 跟踪 alpha.3 标签。任何新的、调用 `ctx.tools` 的测试组合都必须挂载注册表根；任何共享 Client 包都必须从 `/client` 导入 Slot 与 primitive 类型。fork 的 IM 补丁载体有了新包名，其预设与文档引用随之更新。生成的目录现在包含 fork 工具包及其中文译文。

## 验证

`pnpm run typecheck` 通过五道门禁。`pnpm run build` 通过十道门禁。`pnpm run test` 通过 3888 个文件、78,743 个测试，205 个跳过。`pnpm run test:snapshot` 在刷新 ACP 握手与会话期望后回放 4 个文件、338 个测试。`pnpm run doc-sync` 通过全部 53 道门禁，包括持久化历史、翻译配对与生成目录。`pnpm run hygiene` 通过全部 31 道门禁，`pnpm run lint` 零发现，`pnpm run duplication` 零克隆对。
