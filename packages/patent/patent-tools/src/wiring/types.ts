/**
 * 组合点传给各能力域注册函数的共享上下文。
 * @module @deepseek-ai/dsh-patent-tools/wiring/types
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import type { Config } from '../config.ts'

/**
 * Services and paths resolved once for every tool group.
 * Tool registration order is the model-visible order, so each group owns one
 * contiguous span and the groups run in that same order.
 */
export interface PatentToolWiring {
  ctx: Context
  config: Config
  model: PatentModelPort
  figureIndexFile: string
  figureNumeralsFile: string
  chemistryIndexFile: string
  figureOutputDir: string | undefined
  noteDir: string
  /** 部署工作区根；解析相对体例目录。 */
  workspaceRoot: string | undefined
  /**
   * 图工具的案卷工作根：`Config.workbenchCaseRoot`；未配置时按会话工作目录解析。
   * 不回退部署工作区根——打包应用里那是应用 profile，不是案卷所在目录。
   * 附图因此默认落到 `<案卷目录>/04-撰写/`。
   */
  caseWorkRoot: string | undefined
}
