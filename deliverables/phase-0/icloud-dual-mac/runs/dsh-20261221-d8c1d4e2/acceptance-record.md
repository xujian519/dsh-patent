# T3-3 真实双 Mac 验收记录

日期：2026-12-21（Asia/Shanghai）

运行标识：`dsh-20261221-d8c1d4e2`

结果：**三项双设备验收全部通过；正式 `managed-synced` 模式门槛仍未接入，继续关闭。**

## 设备与代码快照

| 角色 | 设备 | 型号 | macOS | 内核 | Node |
|---|---|---|---|---|---|
| A | 本机 | Mac16,7 | 27.3（26C62） | 27.3.0 | v24.22.3 |
| B | 通过 Tailscale 接入的第二台 Mac | Mac16,12 | 27.2.1（26B131） | 27.2.0 | v26.7.0 |

两台设备登录同一个 Apple 账号，使用同一个真实 iCloud Drive 目录 `DSH-Patent-Acceptance/dsh-20261221-d8c1d4e2`。运行数据全部由探针生成的固定虚构内容构成，没有读取真实专利、审查意见或其他用户材料。

验收基于 `codex/patent-case-protocol` 的基线 HEAD 加本轮工作树修复补丁（补丁 SHA-256 `c8daebc81c98fccb5dc1a3232ab78c6e9ad34bb942751acebb6bd8af966bdba7`；基线完整对象标识保留在执行机器的工作树记录中）。两台设备上 `probe.ts`、`macos-icloud.ts` 和 `local-case-store.ts` 的 SHA-256 完全一致：`a9e65b50…`、`cf3e0bbc…`、`cb74bfa2…`。B 的 Node v26.7.0 低于仓库声明的 engines 版本，但同一快照的 dry-run 和全部真实验收步骤均通过；正式构建仍使用仓库支持的 Node 版本。

## 验收结果

| 场景 | 设备与证据 | 结果 |
|---|---|---|
| A 保存初始版本 | A：`01-a-seed.json`，提交 `sha256:253bc988…` | `passed: true`，`evidenceEligible: true` |
| B 收到并顺序续写 | B：`02-b-continue.json`，`sawBaseCommit` 为 A 的 `253bc988…`，提交 `sha256:cbb0bdd9…` | `passed: true`，`evidenceEligible: true` |
| A 收到 B 的续写 | A：`03-a-ack.json`，`sawContinuationCommit` 为 B 的 `cbb0bdd9…` | `passed: true`，`evidenceEligible: true` |
| 两端离线分叉 | A：`04-a-fork.json`，提交 `sha256:916c9995…`；B：`04-b-fork.json`，提交 `sha256:8589eeb4…`；两者 `commonCommitDigest` 均为 `cbb0bdd9…` | 两端均 `passed: true`，执行时 `offline-check-a.log`、`offline-check-b.log` 均为 `Wi-Fi Power (en0): Off` |
| 两个分支均保留 | A：`05-a-verify-fork.json`，两个唯一资源头为 `revision_ee76598e…` 与 `revision_c8faf63e…` | `passed: true`，`requiresResolution: true` |
| A 记录用户选择 | A：`06-a-decide.json`，选择 A、拒绝 B，`decisionDigest` 为 `sha256:e8bde571…` | `passed: true`，`evidenceEligible: true` |
| B 核验同一决定 | B：`07-b-verify-decision.json`，`decisionDigest` 为同一 `sha256:e8bde571…`，唯一决定头 `decision_fc95c00a…` | `passed: true`，`evidenceEligible: true` |

离线分叉执行时，B 的脚本延迟 5 秒再关闭 Wi‑Fi，A 在执行前立即关闭 Wi‑Fi 并在 fork 后至少保持 12 秒离线；B 恢复联网前已完成自己的 fork。两端 `offline-check-*.log` 记录了执行期间的 `Wi-Fi Power (en0): Off`，之后两台设备均已恢复 `On`。

所有步骤输出中的 `rootTransfer.remoteAvailability` 均为 `unconfirmed`。`system-reported-uploaded` 只表示提供程序在本机报告上传状态，不代表另一台设备已经收到。

## 真实设备观察

- B 首次看到新运行目录时，iCloud 只暴露目录占位并让 `ls`/`stat` 返回 `Resource deadlock avoided`；对虚构运行目录及其 `_patent-case` 执行 `brctl download` 实体化后目录可读。
- 文件到达 B 后，提供程序最初将案件包内文件报告为 `not-downloaded`，`MacOsIcloudFileSystem.requestDownload` 发出下载请求后才变为 `current`。A 收到 B 的提交、以及 B 收到 A 的分叉和选择记录时也出现相同状态；操作者在等待期间对案件包文件调用了该适配器的 `requestDownload`，下载请求记录见 `07-b-download-requests.log`。
- 因而正式 `managed-synced` 接入时，宿主必须在读取前处理根目录占位/暂时不可检查状态，并对 `waiting-for-download` 的记录和对象显式调用 `requestDownload` 后重试投影；当前验收探针本身只等待，不会自动发出这些下载请求。

## 结论与后续

T3-3 要求的三项真实双 Mac 行为均已取得同一 Apple 账号、两台物理 Mac、真实 iCloud Drive 目录下的 `evidenceEligible: true` 证据。阶段 3 检查清单中 C3-5 的设备验收证据已具备；本探针不开放 `managed-synced`。仍需单独的代码变更接入正式模式门槛，并补齐正式宿主的根目录实体化与按需下载调度，之后才可继续讨论开放 `managed-synced`。
