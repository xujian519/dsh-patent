/**
 * 工作区目录的物理身份解析。
 *
 * 配置去重、授权比较、模式记录键、模式写锁键与工作目录锚点都必须把同一
 * 物理目录的普通拼写、`..` 相对形式、符号链接别名（Windows 上还有大小写
 * 变体）视为同一个工作区；否则两个正式宿主会为同一目录写不同模式文件并
 * 取得不同锁，让 legacy 写入与受管模式激活失去互斥。
 * @module @deepseek-ai/dsh-patent-case/workspace-identity
 */

import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'

/**
 * 解析工作区的真实根目录。
 *
 * 已存在的路径整体取 realpath（末端是符号链接时归一到目标目录）；尚不存在
 * 的尾部按第一个存在祖先的真实路径拼接，使授权后的文件操作始终落在解析
 * 后的真实根内。
 * @param workspaceRoot - 调用方给出的绝对或波浪线展开路径。
 * @returns 真实根目录的绝对路径。
 */
export function resolveWorkspaceRoot(workspaceRoot: string): string {
  const absolute = resolve(expandHomePath(workspaceRoot))
  if (existsSync(absolute)) return realpathSync(absolute)
  let dir = dirname(absolute)
  let suffix = basename(absolute)
  while (!existsSync(dir)) {
    const parent = dirname(dir)
    // 未挂载的 Windows 盘符与离线 UNC 共享的 dirname 等于自身，不校验会原地循环。
    if (parent === dir) {
      throw new HarnessError(
        `无法解析工作区路径 ${workspaceRoot}：上溯到文件系统根（${dir}）后仍未找到存在的目录`,
        'INVALID_CONFIG',
      )
    }
    suffix = join(basename(dir), suffix)
    dir = parent
  }
  return join(realpathSync(dir), suffix)
}

/**
 * 计算工作区在比较与持久键中使用的身份。
 *
 * 除真实根外，Windows 上按平台规则折叠大小写，使同一目录的不同大小写拼写
 * 得到同一身份键；返回的身份只用于比较与哈希，文件操作仍使用
 * {@link resolveWorkspaceRoot} 的真实路径。
 * @param workspaceRoot - 调用方给出的工作区路径。
 * @param platform - 平台标识；缺省取当前进程平台，测试可注入以验证 Windows 规则。
 * @returns 比较与键计算使用的工作区身份字符串。
 */
export function workspaceIdentityKey(workspaceRoot: string, platform: string = process.platform): string {
  const root = resolveWorkspaceRoot(workspaceRoot)
  return platform === 'win32' ? root.toLowerCase() : root
}
