/**
 * CAD 工具共用的不可变 JSON 来源引用 schema。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/cad-schema
 */

/** 引用 `{ ref, sha256, mediaType }`；宿主按摘要核对不可变资源。 */
export const IMMUTABLE_CAD_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    sha256: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['application/json'], required: true },
  },
} as const
