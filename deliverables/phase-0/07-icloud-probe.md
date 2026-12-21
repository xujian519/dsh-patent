# macOS iCloud Drive 能力探针结果

日期：2026-12-20
系统：macOS 27.3
分支：codex/patent-case-protocol
脚本：deliverables/phase-0/icloud-probe/probe.swift
原始结果：deliverables/phase-0/icloud-probe/latest-result.json

## 执行范围

在系统 iCloud Drive 根目录创建唯一命名的虚构测试目录，不读取或列出任何现有案件。探针使用 NSFileCoordinator 执行协调写入和重命名，读取资源状态，回读内容，再在合成目录内创建硬链接并核对 inode 与内容，最后删除合成目录。

执行命令：

~~~text
swift deliverables/phase-0/icloud-probe/probe.swift "$HOME/Library/Mobile Documents/com~apple~CloudDocs"
~~~

## 实测结果

| 项目 | 结果 |
|---|---|
| 创建被测目录 | 成功 |
| 协调写入虚构文件 | 成功 |
| 回读与写入内容一致 | 是 |
| isUbiquitousItem | true |
| downloadingStatus | NSURLUbiquitousItemDownloadingStatusCurrent |
| 等待 30 秒后的 uploaded | false |
| 等待 30 秒后的 uploading | false |
| hasUnresolvedConflicts | false |
| 协调重命名 | 成功 |
| 重命名后仍是 iCloud 项目 | 是 |
| 创建硬链接 | 成功 |
| 硬链接源与目标 inode 相同且内容一致 | 是 |
| 清理硬链接探针文件 | 成功 |
| 清理合成目录 | 成功 |
| 探针自检 | 通过，关键能力失败时退出码非零 |

## 结论

- 普通用户选择的 iCloud Drive 路径可以被原生文件协调接口识别，基本写入、回读、重命名以及目录内硬链接创建在当前机器可用。
- 硬链接源和目标共享同一 inode 并回读一致，说明不可变发布所用的不替换硬链接在当前 iCloud Drive 挂载上可创建并清理；两台设备之间硬链接关系的传播仍未验证。
- 等待 30 秒后文件仍未报告 uploaded，同时也不报告 uploading。界面不能把“uploading=false”或“本机文件存在”解释为其他设备已经同步，也不能把“尚未上传”当作写入失败。
- uploaded=false 的具体原因可能包括系统排队、同步延迟、账号或服务状态；本次只记录观察，不归因。
- 探针只把目录创建、协调写入、回读一致、iCloud 识别、协调重命名、硬链接创建与清理作为关键断言；uploaded=false 是允许保留的观察值，不使探针失败。

## 尚未实测

以下场景需要后续有控制的测试目录和账户或设备条件，不能从本次结果推断：

- 两台设备之间的实际传播时间和可见性，包括硬链接文件到达另一设备后是否仍保持同一案件包布局。
- 同文件离线并发产生的系统冲突副本。
- 文件被系统移出本机后的按需下载。
- 离线、退出账号、重新登录和目录移动。
- 存储空间不足或 iCloud 配额不足。
- Windows iCloud 文件提供程序。

阶段 3 设计不能把当前布尔状态直接映射为“已同步”。系统只能说明已观察到的事实，产品必须保留本机已保存、系统仍在处理或状态未知的区分。
