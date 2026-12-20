# macOS iCloud 双设备验收步骤

日期：2026-12-21
分支：`codex/patent-case-protocol`
工具：`deliverables/phase-0/icloud-dual-mac/probe.ts`

## 当前状态

2026-12-21 已在设备 A（本机）与设备 B（通过 Tailscale 接入的第二台物理 Mac）之间完成 T3-3 的三项真实双 Mac 验收，全部步骤 `passed: true`、`evidenceEligible: true`。原始两端 JSON、设备与系统版本、离线证据和关键摘要保存在 `deliverables/phase-0/icloud-dual-mac/runs/dsh-20261221-d8c1d4e2/acceptance-record.md`。`managed-synced` 仍继续关闭，原因是探针本身不开放模式，正式模式门槛及宿主侧的根目录实体化、按需下载调度尚未接入。

验收使用固定生成的虚构案件，不读取真实专利、审查意见或用户目录。案件只包含一份文稿，以及围绕同一资源产生的顺序续写、两个离线分支和一次用户选择。工具调用 `LocalCasePackage` 与 `MacOsIcloudFileSystem`，通过 `NSFileCoordinator` 发布不可变文件和提交记录，再由公开投影核验；它不启动正式应用，也不修改正式配置。

## 证据范围

本验收只确认 T3-3 规定的三项基本事实：

1. A 保存后，B 收到准确提交和完整内容，并基于它继续提交；随后 A 收到 B 的提交。
2. 两端从同一个已同步版本修改，联网后两个分支都保留，没有被“最后到达者”覆盖。
3. A 作出选择后，B 收到准确的选择记录，并看到相同的采用分支和拒绝分支。

它不证明 iCloud 已把内容同步到账号内所有设备。每份输出里的 `rootTransfer.remoteAvailability` 都是 `unconfirmed`；`passed: true` 只表示当前 Mac 已经读到并通过协议核验了该步骤要求的内容。退出账号、空间不足、目录移动、按需下载、等待中的记录或对象以及损坏对象重取的本地故障测试已经覆盖；真实设备遇到这些情况时仍补充运行记录。

本次真实试跑观察到：新建运行目录在另一台 Mac 上可能先以不可检查的目录占位出现，文件到达后也可能保持 `not-downloaded`。执行者需使用系统下载能力实体化目录，并在等待同步时通过适配器的 `requestDownload` 请求案件包文件；本次实际调用记录保存在 `07-b-download-requests.log`。正式 `managed-synced` 接入必须把这些动作放进宿主调度，不能只依赖轮询。

## 执行前

1. 使用两台真实 Mac，登录同一个 Apple 账号，并在两台设备上启用 iCloud Drive。
2. 两台 Mac 使用同一个已评审提交运行本工具。记录提交标识、设备标签 A/B、macOS 版本和实际日期，不记录序列号或无关账号信息。
3. 在 A 的 iCloud Drive 中选择专用父目录；本次运行在其下创建一个只含虚构数据的运行目录。不要使用包含真实案件的目录。
4. 为本次运行生成 8 至 63 位的小写字母、数字和连字符标识，并在两台 Mac 上使用同一个值。例如：

```sh
RUN="dsh-$(date +%Y%m%d)-$(uuidgen | tr '[:upper:]' '[:lower:]' | cut -c1-8)"
ROOT="$HOME/Library/Mobile Documents/com~apple~CloudDocs/DSH-Patent-Acceptance/$RUN"
```

真实模式会检查所选目录由 macOS 报告为 iCloud 项目。目录不存在、实际是普通本地目录，或系统没有报告为 iCloud 项目时，命令失败关闭。命令不自动删除 iCloud 中的运行目录。

## 执行步骤

### 1. A 保存初始版本

在 Mac A 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts seed \
  --root "$ROOT" --run "$RUN"
```

成功输出包含 `evidenceEligible: true`、初始修订编号、内容摘要和提交摘要。保留完整 JSON。等待 iCloud 把新建的运行目录显示在 Mac B。

### 2. B 收到并继续保存

在 Mac B 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts continue \
  --root "$ROOT" --run "$RUN"
```

B 等待 A 的准确提交与完整字节都可用后，才创建只有一个父提交的顺序续写。保留完整 JSON，并核对其中的 `sawBaseCommit` 等于 A 的 `commitDigest`。

### 3. A 收到 B 的续写

在 Mac A 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts ack \
  --root "$ROOT" --run "$RUN"
```

成功说明 A 读到了 B 的准确提交、唯一父提交和完整内容。保留完整 JSON，并核对 `sawContinuationCommit` 等于 B 输出中的 `commitDigest`。

### 4. 两端离线，从同一版本各写一次

确认上一步已经在两台 Mac 成功，然后同时关闭两台设备的 Wi-Fi 和有线网络。不要只关闭一台，也不要在制作两个分支之间重新联网。

在 Mac A 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts fork \
  --root "$ROOT" --run "$RUN" --branch a
```

在 Mac B 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts fork \
  --root "$ROOT" --run "$RUN" --branch b
```

两个命令都必须使用前一步顺序续写提交作为唯一父提交。保留两端 JSON，并核对两者的 `commonCommitDigest` 相同。

### 5. 恢复联网并核对两个分支都保留

恢复两台 Mac 的网络，等待系统完成文件传输。然后在 Mac A 执行：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts verify-fork \
  --root "$ROOT" --run "$RUN"
```

成功输出必须同时列出分支 A 和 B 的提交，`requiresResolution` 为 `true`，且两者是唯一资源头。超时或任一分支缺失时不改脚本，不手工合并目录，本次验收失败。

### 6. A 记录用户选择，B 核对同一决定

在 Mac A 从 A、B 两个分支中选择一个。以下示例选择 A，选择 B 时把两个参数都改为 `b`：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts decide \
  --root "$ROOT" --run "$RUN" --select a
```

保留输出中的 `decisionDigest`，然后等待 Mac B 收到决定。在 Mac B 执行同一个选择：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts verify-decision \
  --root "$ROOT" --run "$RUN" --select a
```

B 只有在两个分支、准确选择记录和完整内容都可用，且选择与拒绝的分支完全一致时才成功。两边输出中的 `decisionDigest` 必须相同。

## 通过判据

| 场景 | 必须保留的设备证据 | 不通过条件 |
|---|---|---|
| A→B→A 顺序使用 | B 的 `sawBaseCommit` 等于 A 的初始提交；A 的 `sawContinuationCommit` 等于 B 的续写提交 | 只看到记录但内容不完整、父提交不符、任一端超时 |
| 同版本离线分叉 | 两端分叉使用相同 `commonCommitDigest`；A 的 `verify-fork` 和 B 的最终决定核验都看到两个唯一头 | 一个分支被覆盖或当作最后到达者、出现额外头、需要人工复制文件才能成功 |
| 决定回传一致 | A 的选择记录摘要等于 B 核验时的摘要，选中和拒绝的分支相同，决定状态为 `ready` | 决定晚到后仍显示为可用、选择不同、只看到决定记录却看不到内容和父分支 |

全部命令的 `evidenceEligible` 必须为 `true`，且执行记录必须能对应到两台不同物理 Mac 和同一 Apple 账号。只在同一台 Mac 上运行、手工复制文件、修改摘要或使用 `dry-run`，都不能使 G3 通过。

三项实测已于 2026-12-21 通过；仍需由单独代码变更接入正式模式门槛，并接入上述根目录实体化和按需下载调度。本探针本身不会开放 `managed-synced`。任何一项失败时继续保持 `managed-local`，不放宽锁或协议。

## 单机自检

以下命令验证探针流程和协议夹具，不接触 iCloud，不能作为双设备验收证据：

```sh
pnpm exec tsx deliverables/phase-0/icloud-dual-mac/probe.ts dry-run
```

2026-12-21 已在当前 macOS 工作树验证该命令通过，输出 `passed: true`、`acceptanceEvidence: false`。探针使用固定虚构内容；记录时间和参与方标识也是合成值，真实执行时间、系统版本和设备对应关系由各 Mac 输出及人工执行记录保留。
