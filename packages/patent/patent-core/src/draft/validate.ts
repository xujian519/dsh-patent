/**
 * src/draft/validate — 受控草案校验。
 *
 * 草案来自模型工具参数（tool JSON 边界），入口一律为 unknown：校验即窄化，
 * 通过时返回按已校验分量重新组装的草案对象，失败时聚合全部违规一次抛出
 * {@link DraftValidationError}。违规消息面向模型可读：未知键一律列出可用项。
 *
 * 公共读取原语与错误类在 validate-shared.ts，claims-spec 申请文件草案校验在
 * validate-spec.ts，文书模板草案校验在 validate-template.ts；本模块保留既有导入路径。
 */

export { DraftValidationError } from './validate-shared.ts'
export { validateSpecDraft } from './validate-spec.ts'
export { validateTemplateDraft } from './validate-template.ts'
