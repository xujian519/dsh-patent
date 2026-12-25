/**
 * FreeCAD 子进程的环境隔离。
 * @module @deepseek-ai/dsh-patent-tools/figure/freecad-isolation
 */

import { join } from 'node:path'

/**
 * 把 HOME、配置、缓存与临时目录指向单个隔离目录。
 * @param homeDir - 本次调用独占的隔离目录。
 * @returns 传给 FreeCAD 子进程的环境覆盖。
 */
export function freeCadIsolationEnvironment(homeDir: string): Record<string, string> {
  return {
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, '.config'),
    XDG_CACHE_HOME: join(homeDir, '.cache'),
    XDG_DATA_HOME: join(homeDir, '.local'),
    TEMP: homeDir,
    TMP: homeDir,
    TMPDIR: homeDir,
  }
}
