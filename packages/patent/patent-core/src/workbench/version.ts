/**
 * 专利制图工作台 DTO 契约版本。
 *
 * 字段增删或语义不兼容变化时新增版本常量并保留旧版读取；浏览器与 Host 必须
 * 交换同一版本，缺版本或未知版本按 `invalid-input` 拒绝。
 * @module @deepseek-ai/dsh-patent-core/workbench/version
 */

// 废弃策略：@deprecated use V2 after 2027-01-01
/** 工作台只读快照与受限补丁命令的 DTO 版本。 */
export const WORKBENCH_DTO_V1 = 1

/** 当前工作台 DTO 版本号。 */
export type WorkbenchDtoVersion = typeof WORKBENCH_DTO_V1
