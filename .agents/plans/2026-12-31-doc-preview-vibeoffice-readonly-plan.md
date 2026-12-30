# 文档侧栏预览最小可靠修复方案：VibeOffice（Quire）只读 DOCX 预览

- 日期：2026-12-31（Asia/Shanghai）
- 状态：方案，待批准后实施（本文件只做设计，不改产品代码）
- 范围：`packages/client/ui-sidebar-documentpreview`、`apps/web/public` 静态资源、相关测试与文档；仅替换侧栏 DOCX 只读预览的默认渲染器
- 依据：2026-12-31 只读预览 POC（记录在 `/Users/xujian/Documents/dsh-notes/vibeoffice-readonly-preview-poc.md`）与 `dsh-libreoffice-kit` 字体/编辑器调研（`/Users/xujian/Documents/dsh-notes/dsh-libreoffice-kit-font-editor-plan.md`）
- 现状基线：仓库工作树干净，本轮无源码改动

## 1. 改动总述

### 1.1 要修的问题与实测证据

侧栏文档预览当前的 DOCX 路径由 `ui-sidebar-documentpreview` 的 Office 渲染器承担：`OfficeBody` 在桌面端优先走 `sidebar.right.tab.document.office.native` 槽位（实验性 frame-forwarding 原生只读预览），否则走 `OfficeFallbackBody`，由 Host 端 `office-kit` 调 LibreOfficeKit 把 DOCX 转成 PDF 再用 PDF.js 显示（证据：[OfficeBody.tsx](../../packages/client/ui-sidebar-documentpreview/src/client/office/OfficeBody.tsx)、[office/index.ts](../../packages/client/ui-sidebar-documentpreview/src/client/office/index.ts)）。

实测一份测试专利稿（`sample-patent.docx`，WPS 12.1 生成，`docProps/app.xml` 存储 `Pages=15`）时暴露两个问题：

| 项 | 现有 LibreOfficeKit（office-kit 转 PDF） | VibeOffice Quire（POC） |
| --- | --- | --- |
| 总页数 | **21 页**（权利要求书 3 页、说明书 11 页） | **15 页**（摘要 1 + 摘要附图 1 + 权利要求书 2 + 说明书 6 + 附图 5，与 WPS 存储页数一致） |
| 行距观感 | 明显偏大（说明书部分比 Word/WPS 多出约一倍页数） | 与 WPS 存储页数一致 |
| 附图 | 可渲染 | 第 2、11–15 页附图与标号正常 |
| 文本选择 | 支持 | DOM 选区可取正文 |
| 缺字体 | 有 `missingFonts` 提示 | 无提示，硬编码 CSS 栈替换（楷体/仿宋 → Songti SC，仿宋_GB2312 → Arial 兜底） |

POC 另确认：Quire 只读位必须显式设置 `L.ed.readOnly = true` 与 `L.layout.root.contentEditable = 'false'`（实测可阻断 CDP 输入；`setView('reading')` 单独使用仍可编辑）；本地加载无外部请求、无控制台错误；`public/` 共 16 MB（`quire` 2 MB、`common` 8.7 MB、`fonts` 1.1 MB），纯静态 HTML/JS、Apache-2.0。

结论：对“只读预览”而言，VibeOffice Quire 的版式保真明显好于现有 LibreOfficeKit 路径，是本次“最小可靠修复”的目标引擎。

### 1.2 目标与非目标

**目标**

1. 侧栏打开 `.docx` 时，默认使用 vendored VibeOffice Quire 做只读渲染；页数、换行与 Word/WPS 对齐，文本可选中复制。
2. 只读强制生效：任何输入、命令、保存/打印入口都不能修改文档或触发下载。
3. 原有 Office 渲染器（桌面原生 LibreOfficeKit / Web 端 office-kit 转 PDF）保持注册，作为渲染器下拉里的可选回退，并在 Quire 渲染失败时用户可一键切回。
4. 全部资产、网络与许可可控：离线可用，零外部请求，来源与哈希可校验。

**明确不做（非目标）**

- 不支持编辑/保存：Quire 仍是只读预览，不暴露保存、新建、打开对话框。
- 不改 VibeOffice 上游字体逻辑：不修楷体/仿宋/仿宋_GB2312 的替换栈，不新增缺失字体提示（见 D-02）。
- 不改 office-kit / LibreOfficeKit 导出链路：agent 工具与导出 PDF 仍走原路径，预览与导出页数可能不一致（见 D-03）。
- 不处理 `.pptx`、`.xlsx`、二进制 `.doc`、`.ppt`、`.xls`；不引入 VibeOffice 的 Lectern/Ledger，也不引入其 Tauri 桌面壳。
- 不新建 workspace 包：在现有 `ui-sidebar-documentpreview` 包内新增 client 模块（避开新包引用的 tsconfig/locale/覆盖率/工具目录重门禁）。

### 1.3 方案要点（为何是“最小可靠”）

1. **作为独立渲染器注册，而不是改 `OfficeBody` 分支**：复用既有 `documentPreviews.register` 机制，注册 `id='@deepseek-ai/dsh-client-ui-sidebar-documentpreview/vibeoffice'`、`extensions=['docx']`、`binaryExtensions=['docx']`、`priority='builtin'`、`loading='bytes-complete'`。`matchingDocumentPreviews` 排序为 rank → 后缀长度 → 注册顺序（[registry.ts](../../packages/client/ui-sidebar-documentpreview/src/client/contract/registry.ts)），因此在 `registerOffice` 之前注册即可成为默认；Office 渲染器留在渲染器下拉中，零改动地充当回退与对照。
2. **字节加载零新增 RPC**：`bytes-complete` 已由 `TextPreview`/`face.ts` 通过既有 `workspaceFiles.readBytes` 授权读取并交给 body（`content.kind === 'bytes'`，含 `Blob`、`version`），与 PDF/Excel 渲染器同一条路径（[pdf/index.ts](../../packages/client/ui-sidebar-documentpreview/src/client/pdf/index.ts)、[face.ts](../../packages/client/ui-sidebar-documentpreview/src/client/face.ts)）。不需要改 Host、office-kit 或 Remote。
3. **同源隔离 iframe 承载 Quire**：新建 `VibeOfficeBody` 渲染 `<iframe src="/vibeoffice/quire/index.html">`，父页把 DOCX 字节经 `postMessage`（校验 `event.origin === location.origin` 与 `event.source === iframe.contentWindow`）传给 iframe 内的薄桥接脚本 `dsh-preview.js`；脚本调用 POC 验证过的内部 API 路径 `L.docx.read(buffer)` + `L.app.loadDoc(doc, 'doc', { saved: true })`，随后立即设置只读位，完成后回执 `{type:'rendered', pages}`；失败回执 `{type:'failed', message}` 由 body 显示既有失败态与“重试”。iframe 的 Quire 页面自带严格 CSP（`default-src 'self'; connect-src 'self' ...; frame-src 'none'`，无 `frame-ancestors`），vendor 时收紧 `connect-src` 去掉 `vibeoffice.work` 与 `ipc:` 以强制零外联。
4. **只读与界面裁剪**：`dsh-preview.js` 在 iframe 内（a）设 `L.ed.readOnly = true` 且 `L.layout.root.contentEditable = 'false'`，不依赖 `reading` 视图；（b）注入只读样式隐藏 Quire 的功能区/菜单/工具栏/状态栏，仅保留页面区滚动、文本选择与 Ctrl+滚轮缩放；（c）在 document 捕获阶段拦截 `Ctrl/Cmd+S/P/O/N` 等快捷键与 `drop` 事件。DSH 外层仍使用既有预览工具栏（重载等）。
5. **静态资源放 `apps/web/public/vibeoffice/`**：Vite 构建会把 `public/` 复制进 `dist/`，Web 与 Desktop（`apps/desktop` 直接服务 `dsh-web-frontend/dist`）同源提供，无需改服务端路由。只 vendor Quire 运行所需子树：`quire/**`、`common/**`（含 `dict` 与 `legacy/import.js`，因 `quire/index.html` 直接加载 `scout` 与 `legacy/import.js`）、`fonts/**`；加上仓库 `LICENSE`、`oss-licenses.html`、`fonts/LICENSES.txt` 等许可文件。上游固定到 commit `1b035e690c6ce64f56bdf487bde798eda06e271d`（2026-12-13，`main`），并在 `VENDOR.md` 记录来源、裁剪规则、本地补丁（`index.html` 增加一行 `dsh-preview.js` 引入、收紧 `connect-src`）与逐文件 SHA-256；配套 `scripts/vendor-vibeoffice.mjs`（重放拷贝/补丁/写清单）与校验测试，保证升级可复现、无悄悄漂移。
6. **配置开关**：在现有 `DocumentPreviewConfig` 增加 `vibeOfficePreview: boolean`（默认 `false`，PR-02 改为 `true`），关闭时完全不注册新渲染器，等价现状；这给部署方提供按 `cordis.yml` 回退的 kill switch，符合仓库“部署差异项进已验证 Config”的规则。

### 1.4 被否决的备选

- **在 `OfficeBody` 内部加 DOCX → Quire 分支**：改动集中但耦合既有原生槽位、失败回退、字体提示（`FontNotice`）与 PDF 缓存语义，回退路径不再由渲染器下拉统一承担；不如独立渲染器干净。
- **把 Quire 打包进 JS bundle（`?raw`/base64）**：约 12 MB 文本内联进 client chunk，构建与首屏代价高，且 Quire 页面 CSP `script-src 'self'` 在 blob/srcdoc 下不成立；同源静态资源更简单。
- **直接替换/删除 Office 渲染器**：失去对照与回退，也无法按渲染器切换检查字体问题；风险最大。
- **改用 VibeOffice Tauri 桌面壳**：引入一套新的原生桌面应用，违反“最小”，且其 macOS/Windows 保存路径尚未实测。

## 2. PR 清单、落地顺序、依赖图、文件矩阵

| PR | 内容 | 依赖 | 默认行为变化 | 评审门 |
| --- | --- | --- | --- | --- |
| **PR-01** | vendor 资源 + 桥接脚本 + 新渲染器 + Config 开关（默认 `false`）+ 单测 + 文档 | 无（从 trunk 拉分支） | 无（开关关闭时与现状完全一致；开启后 `.docx` 默认走 Quire） | 常规评审 |
| **PR-02** | 将 `vibeOfficePreview` 默认改为 `true` + 实测证据/GIF + README/升级说明 | PR-01（可在其合入后从 trunk 拉分支） | **有**：`.docx` 预览默认引擎由 Office（LibreOfficeKit/PDF）切换为 Quire；渲染器下拉可切回 Office | **需操作者评审后合并**（改变用户可见交互） |

依赖图：

```
trunk ──▶ PR-01（默认关，纯增量） ──▶ PR-02（默认开，用户可见）
```

PR-01 文件矩阵（每列一个文件/目录）：

| 归属 | 路径 | 动作 |
| --- | --- | --- |
| 静态资源 | `apps/web/public/vibeoffice/**`（`quire/`、`common/`、`fonts/`、`LICENSE`、`oss-licenses.html`、`VENDOR.md`、`quire/dsh-preview.js`） | 新增（vendor + 薄桥接脚本 + 本地补丁） |
| 客户端模块 | `packages/client/ui-sidebar-documentpreview/src/client/vibeoffice/index.ts` | 新增：注册定义 + 字典 + keyed slot body |
| 客户端模块 | `packages/client/ui-sidebar-documentpreview/src/client/vibeoffice/VibeOfficeBody.tsx` | 新增：iframe、字节桥、就绪/失败/重试、加载指示 |
| 客户端模块 | `packages/client/ui-sidebar-documentpreview/src/client/vibeoffice/protocol.ts` | 新增：postMessage 请求/回执类型与运行时校验 |
| 客户端模块 | `packages/client/ui-sidebar-documentpreview/src/client/vibeoffice/locales.ts` | 新增：渲染器标题与失败/加载文案（8 语言字典与既有 `sidebarPdf`/`sidebarOffice` 对齐） |
| 注册入口 | `packages/client/ui-sidebar-documentpreview/src/client/index.ts` | 在 `registerOffice` 之前按配置调用 `registerVibeOffice(ctx, config)` |
| 配置 | `packages/client/ui-sidebar-documentpreview/src/index.ts`、`src/types.ts`、`src/defaults.ts` | 新增 `vibeOfficePreview` Config 字段与类型、默认常量 |
| 脚本 | `scripts/vendor-vibeoffice.mjs`（或 `apps/web/scripts/`，按 `scripts/AGENTS.md` 落位） | 新增：重放 vendor 拷贝、补丁与清单校验 |
| 测试 | `packages/client/ui-sidebar-documentpreview/tests/vibeoffice-registration.client.spec.ts`、`vibeoffice-body.client.spec.tsx`、`vibeoffice-vendor.client.spec.ts`、扩展 `config.host.spec.ts` | 新增/扩展 |
| 文档 | `packages/client/ui-sidebar-documentpreview/README.md`、`README.zh.md`（及 `README.i18n.yaml` 侧车） | 更新：注册了什么/已知限制（字体替换、无编辑、与导出不一致） |

PR-02 文件矩阵：

| 归属 | 路径 | 动作 |
| --- | --- | --- |
| 配置 | `packages/client/ui-sidebar-documentpreview/src/index.ts` | `vibeOfficePreview` 默认 `false` → `true` |
| 测试 | `tests/config.host.spec.ts`、`tests/vibeoffice-registration.client.spec.ts` | 默认值与默认渲染顺序断言更新 |
| 文档 | `packages/client/ui-sidebar-documentpreview/README.md`/`README.zh.md`、相应升级指南（按 `dsh-create-upgrade-guide`） | 说明默认预览引擎切换、回退方式（配置开关/渲染器下拉）与已知限制 |
| 证据 | PR 描述内嵌真实服务器录制的 GIF + 实测记录 | 按仓库规则（GUI 行为变更需 GIF） |

## 3. PR-01：Quire 只读渲染器上线（默认关闭）

- [ ] **依赖**：无；从 trunk 拉分支。先阅读 `packages/client/ui-sidebar-documentpreview/README.zh.md`、`src/client/index.ts`、`src/client/pdf/index.ts`、`src/client/office/OfficeBody.tsx` 与 `scripts/AGENTS.md`。
- [ ] **文件**：见 §2 PR-01 文件矩阵。
- [ ] **单一改动**：新增一个受配置开关控制的 DOCX 只读渲染器，使用 `apps/web/public/vibeoffice` 的 vendored Quire 与同源 iframe；默认关闭时不改变任何现有行为。

### 3.1 实现要点清单（供实施时勾）

- [ ] `VibeOfficeBody` 接收 `DocumentContent`：`kind === 'bytes'` 时取 `Blob.arrayBuffer()` 经 `postMessage({type:'vibeoffice:open', bytes}, location.origin, [bytes])` 发送；`kind !== 'bytes'` 显示加载指示等待；`revision` 变化时重新发送字节（复用已挂载 iframe，或重建 iframe 以丢弃旧文档状态）。
- [ ] 桥接协议只接受 `event.origin === location.origin` 且 `event.source === window.parent`（子侧）/ `event.source === iframe.contentWindow`（父侧）的消息；字段做白名单校验，拒绝未知 `type`。
- [ ] 子侧 `dsh-preview.js` 按序执行：`L.docx.read(bytes.buffer)` → `L.app.loadDoc(doc, 'doc', { saved: true })` → `L.ed.readOnly = true` → `L.layout.root.contentEditable = 'false'` → 注入只读样式隐藏 chrome → 等待 `document.fonts.ready` 与分页稳定 → 回执 `{type:'vibeoffice:rendered', pages}`；任一步异常回执 `failed` 与消息。注意 `L.app.loadDoc` 与 `L.docx.read` 是 VibeOffice 内部 API，固定 commit 的 vendor 清单测试会守住它们的存在（`quire/js/app.js`、`docx-read.js` 或 `tools/ooxml/cdp.mjs` 同源用法）。
- [ ] 隐藏 chrome 的样式用 `html.dsh-readonly-preview` 类名限定，不修改 Quire 自身 CSS；保留页面区、选择、复制、Ctrl+滚轮缩放；拦截 `keydown` 中 `Ctrl/Cmd+S/P/O/N` 与 `beforeprint`；`dragover/drop` 阻止。
- [ ] 失败态：iframe `error`/超时（复用既有失败样式与 `retry` 本地化键）、`failed` 回执、iframe 未加载（如静态资源缺失）都显示 `data-vibeoffice-failed` 失败视图 + 重试按钮，并在说明里提示可在渲染器下拉切回“Office 文档”。
- [ ] 注册元数据：`id` 固定 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/vibeoffice`；`extensions=['docx']`、`binaryExtensions=['docx']`、`priority='builtin'`、`loading='bytes-complete'`、`wrap:false`；标题走 locale（如 zh「文档预览」/ en「Document preview」，与既有「Office 文档 / Office document」区分），8 语言字典补全。
- [ ] 仅在 `config.vibeOfficePreview` 为 `true` 时注册；注册顺序在 `registerOffice` 之前，使 Quire 成为 `.docx` 默认（`matchingDocumentPreviews` 注册顺序 tie-break）。
- [ ] vendor：`scripts/vendor-vibeoffice.mjs` 从 `https://github.com/tcchen2026/VibeOffice` commit `1b035e690c6ce64f56bdf487bde798eda06e271d` 拷贝 `public/{quire,common,fonts}` 与许可文件到 `apps/web/public/vibeoffice/`，对 `quire/index.html` 应用两处补丁（`connect-src` 去掉 `https://vibeoffice.work ipc: https://ipc.localhost`；`</body>` 前加 `<script src="./dsh-preview.js"></script>`），写 `VENDOR.md` 与逐文件 SHA-256 清单；`dsh-preview.js` 由仓库维护。
- [ ] JSDoc 与注释遵循 `verify-export-jsdoc`；新文件登记到相应 tsconfig 编译面（`tsconfig.client.json` 若显式 files）；不改动 `OfficeBody` 与 office 渲染器代码。

### 3.2 验证

**单测盒**

- [ ] `pnpm exec vitest run packages/client/ui-sidebar-documentpreview/tests` 全绿，含新增 `vibeoffice-*.spec.ts(x)` 与既有 `office-*`、`config.host.spec.ts`。
- [ ] 新增单测覆盖：注册元数据与顺序（开启时 `.docx` 匹配列表首位为 vibeoffice、次位为 office；关闭时仅 office）；`VibeOfficeBody` 在 jsdom 中对 `bytes` 内容发出 `postMessage`（目标 origin、transfer 列表、消息体）、忽略错误来源消息、`rendered` 后显示 iframe、`failed`/超时显示失败态与重试；`config` 默认值/非法值拒绝。
- [ ] vendor 校验测试：清单与磁盘文件哈希一致、`index.html` 含 `dsh-preview.js` 且不含 `vibeoffice.work`、许可文件存在。
- [ ] 门禁：`pnpm run verify-client-ui-i18n`、`pnpm run verify-export-jsdoc`、`pnpm run verify-md-wrap`、`pnpm run verify-md-links`（README 与计划文件）；涉及文档时 `pnpm run test:docs`。

**实测盒（真实运行面）**

- [ ] 在 `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` 的侧栏打开 `sample-patent.docx`（开关打开）：通过条件 = 页面显示 15 页、文本可选中为文档首段正文、第 2 与 11–15 页显示附图、状态栏/菜单不可见、无编辑入口。
- [ ] 只读验证：点击正文后以真实键盘/CDP 输入字符与 Ctrl/Cmd+S、Ctrl/Cmd+P → 文档文本长度不变、无保存/打印对话框、无下载。
- [ ] 网络与错误验证：DevTools Network 过滤 `127.0.0.1` 之外为 0 请求；Console 与 CSP violation 为 0。
- [ ] 回退验证：在渲染器下拉切到「Office 文档」→ 现有路径正常（web 端转 PDF、桌面端原生预览）；刷新源文件或点击重载 → Quire 重新渲染到新版字节；将 `vibeOfficePreview` 设为 `false` 重启 → 行为与 trunk 一致。
- [ ] 失败路径验证：临时让 `/vibeoffice/quire/index.html` 返回 404（或发非法字节）→ 显示失败视图与重试，不白屏；通过渲染器下拉切回 Office 仍可用。
- [ ] 桌面端（`pnpm dev:desktop` 或已打包应用）重复上述打开与只读检查各一次，确认静态资源随 `dsh-web-frontend/dist` 提供。

**性能盒（PR-01 实测前先在 trunk 测基线）**

- 指标：侧栏打开同一份 DOCX 到首屏第一页可见/绘制的耗时（热缓存，3 次取中位数）。
- 探针：`pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` + Playwright/DevTools Performance 时间戳（从点击文件到第一页有内容）；桌面端用 `pnpm dev:desktop` 同样测量。先在 trunk 上测出 web（PDF 转换路径）与桌面（原生预览路径）基线并记录数字；POC 单机隔离渲染参考值为 569 ms。
- 失败门槛：Quire 首屏中位耗时 > max(2 × trunk 同端基线, 2500 ms) 即判失败，需优化后再合并。

**回滚**

- 配置开关 `vibeOfficePreview: false` 即时恢复现状；或 `git revert` PR-01（纯新增模块 + 静态资源 + 配置字段，无数据/持久化迁移）。

## 4. PR-02：默认启用 Quire 并补齐用户可见说明（需操作者评审）

- [ ] **依赖**：PR-01 已合入并完成其全部实测盒；如 PR-01 期间发现需调整实现，先合修正再开本 PR。
- [ ] **文件**：见 §2 PR-02 文件矩阵。
- [ ] **单一改动**：将 `vibeOfficePreview` 默认值改为 `true`，使 `.docx` 默认预览引擎变为 Quire；补升级指南/README 与 PR GIF。

### 4.1 实现与文档清单

- [ ] `src/index.ts` 默认值 `false` → `true`；更新 `config.host.spec.ts` 与注册顺序断言。
- [ ] README 中英文：说明 `.docx` 默认预览为 Quire 只读渲染；渲染器下拉可切回 Office 文档；配置开关；已知限制（字体替换、无编辑、预览与 agent 导出 PDF 可能页数不同、零外联）。
- [ ] 升级指南（按 `.agents/skills/dsh-create-upgrade-guide/SKILL.md`）：记录产品可见行为变更、回退开关与已知限制。
- [ ] PR 描述附真实服务器录制的 GIF（打开专利稿预览、选中文本、切回 Office 渲染器），遵循 `record-browser-gif` 规则。

### 4.2 验证

**单测盒**

- [ ] `pnpm exec vitest run packages/client/ui-sidebar-documentpreview/tests` 全绿；默认配置下 `.docx` 默认渲染器为 vibeoffice。
- [ ] 文档门禁：`pnpm run test:docs`、`pnpm run verify-md-wrap`、`pnpm run verify-md-links`。

**实测盒**

- [ ] 在默认配置（不改 `cordis.yml`）下按 PR-01 的同一套场景复测：15 页、文本可选、只读输入被拦截、零外部请求、零 console 错误、渲染器下拉可切回 Office 并正常显示、重载有效。
- [ ] Web 与桌面各跑一次；PR GIF 与实测记录中的页数、耗时与命令一致。

**性能盒**

- [ ] 复用 PR-01 的性能探针；与 PR-01 记录的基线对比不得回退超过 2 × trunk 基线或 2500 ms（以更严格者为准），并记录最终数字。

**回滚**

- 将默认值改回 `false`（一行）或 `git revert` PR-02。

## 5. 待操作者决定

| # | 事项 | 推荐 | 说明 |
| --- | --- | --- | --- |
| D-01 | 是否按“PR-01 默认关 → PR-02 默认开”两步走 | 同意 | 两步都有可验证证据，默认关阶段可先内部验证一轮再切默认 |
| D-02 | 字体替换是否接受现状（楷体/仿宋 → Songti SC、仿宋_GB2312 → Arial/PingFang、无缺失字体提示） | 本轮接受，另开可选 PR | 如需修，需在 vendor 里改 `common/core.js` 的 `CJK_STACKS`/别名并加映射，属对上游 JS 的 fork 补丁，需独立评审；缺失字体提示需另加诊断（可复用 office-kit 的 `missingFonts`，但会引入额外 Host 调用） |
| D-03 | 预览（Quire 15 页）与 agent 导出 PDF（LibreOfficeKit 21 页）不一致是否本轮不处理 | 本轮不处理并记录 | 导出链路改引擎是另一项工作；本轮只修侧栏预览 |
| D-04 | 新渲染器在渲染器下拉中的名称 | zh「文档预览」/ en「Document preview」 | 与现有「Office 文档 / Office document」区分；可在 PR-01 文案评审时再改 |

## 6. 仍未证明 / 已知风险

- 只测了一份测试专利稿，且页数基准是 WPS 写入 `docProps/app.xml` 的 `Pages`，未与 Word/WPS 实际打印 PDF 逐页比对；PR-01 实测盒应至少再取 2–3 份不同来源（Word 生成 / WPS 生成）的专利稿做页数与换行抽查（结果记录进 PR，不一定固化为自动测试）。
- 大文档（数百页）与含大量图片/公式/修订/批注文档的 Quire 渲染耗时与内存未测；性能盒只覆盖当前专利稿样本。
- 远程执行主机（SSH/remote host）场景下 `bytes-complete` 读取大 DOCX 的传输与超时未验证（复用既有预览读取路径，但 Quire iframe 走的是浏览器端字节）。
- 未验证 iframe 内 Quire 在桌面 Electron 的实际 CSP 行为（Web 与 Desktop 同源静态服务应一致；PR-01 桌面实测盒覆盖）。
- Quire 内部 API（`L.docx.read`、`L.app.loadDoc`、`L.ed.readOnly`、`L.layout.root`）非公开契约，上游升级可能改签名；由 vendor 清单/固定 commit 与校验测试约束，升级时需重跑 POC 中的只读/页数探针。
- PPTX/XLSX/二进制 `.doc` 的预览保真不在本次范围；“旧 Office 渲染器在桌面端仍为 LibreOfficeKit 原生预览”这一现状不变。

## 7. 复现 POC 的命令（证据来源，非本方案交付物）

POC 资产在 `/tmp/vibeoffice-poc/`（上游 commit `1b035e69`，本地 server + headless Chrome CDP）：

```bash
cd /tmp/vibeoffice-poc/repo && python3 tools/serve.py 8760 &
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-port=9222 --user-data-dir=/tmp/vibeoffice-poc/chrome-profile --no-first-run about:blank &
cd /tmp/vibeoffice-poc && node poc2.mjs && node poc3.mjs && node poc4.mjs && node poc-fonts.mjs
```

对应记录见 `/Users/xujian/Documents/dsh-notes/vibeoffice-readonly-preview-poc.md`（桌面副本同名）与 `/Users/xujian/Documents/dsh-notes/dsh-libreoffice-kit-font-editor-plan.md`。
