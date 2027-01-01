/**
 * 成文与验收两个工具结果共用的 JSON schema 片段。
 *
 * 两处的输出都带 `SectionTally`；schema 与 `types.ts` 的声明必须同步，放在这里就只有
 * 一处要改。成文结果现在内嵌验收结论，因此 `VERIFY_RESULT_SCHEMA` 同时归这两个工具使用。
 * @module @deepseek-ai/dsh-patent-filing/tool/schemas
 */

/** 一节承载的内容量（`SectionTally`）的 JSON schema。 */
export const SECTION_TALLY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    key: { type: 'string', required: true },
    paragraphs: { type: 'number', required: true },
    figures: { type: 'number', required: true },
  },
} as const

/** 最终交付核验（`FigureDeliveryVerification`）的 JSON schema。 */
export const FIGURE_DELIVERY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', required: true, enum: ['verified', 'mismatch', 'not_assessed'] },
    acceptanceRef: { type: 'string', required: true },
    evidenceGrade: { type: 'string', enum: ['pdir', 'basic', 'draft'] },
    artifactRef: { type: 'string' },
    docxSha256: { type: 'string' },
    mediaCount: { type: 'number' },
    deliveryArtifactRef: { type: 'string' },
    deliveryManifestSha256: { type: 'string' },
    pdfSha256: { type: 'string' },
    figureNumbers: { type: 'array', items: { type: 'number' } },
    issues: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          code: { type: 'string', required: true },
          message: { type: 'string', required: true },
        },
      },
    },
  },
} as const

/** 内容卫生扫描摘要（`ContentHygieneReport`）的 JSON schema。 */
export const CONTENT_HYGIENE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    deliveryProfile: { type: 'string', required: true, enum: ['review', 'formal'] },
    policyDigest: { type: 'string', required: true },
    internalTraces: { type: 'array', required: true, items: { type: 'string' } },
    bodyPlaceholders: { type: 'array', required: true, items: { type: 'string' } },
    bibliographicPlaceholders: { type: 'array', required: true, items: { type: 'string' } },
    effectSourceHints: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

const VERIFY_RESULT_COMMON_PROPERTIES = {
  passed: { type: 'boolean', required: true },
  errors: { type: 'array', required: true, items: { type: 'string' } },
  templateFingerprint: { type: 'string', required: true },
  figureDelivery: FIGURE_DELIVERY_SCHEMA,
  info: {
    type: 'object',
    additionalProperties: false,
    required: true,
    properties: {
      sections: { type: 'number', required: true },
      headers: { type: 'array', required: true, items: { type: 'string' } },
      paragraphs: { type: 'number', required: true },
      claims: { type: 'number', required: true },
      numbering: { type: 'string', required: true },
      tables: { type: 'number', required: true },
      figures: { type: 'number', required: true },
      layout: { type: 'array', required: true, items: SECTION_TALLY_SCHEMA },
      template: {
        type: 'object',
        additionalProperties: false,
        required: true,
        properties: {
          sections: { type: 'number', required: true },
          sizes_pt: { type: 'array', required: true, items: { type: 'number' } },
          line_spacings: { type: 'array', required: true, items: { type: 'number' } },
        },
      },
      contentHygiene: CONTENT_HYGIENE_SCHEMA,
      engineVersion: { type: 'string' },
      unmeasured: { type: 'array', items: { type: 'string' } },
    },
  },
} as const

/** 验收结论（`FilingVerifyResult`）的 JSON schema；独立验收与成文后自动验收共用。 */
export const VERIFY_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...VERIFY_RESULT_COMMON_PROPERTIES,
    docxPath: { type: 'string', required: true },
  },
} as const

/** 受管成文内嵌验收结论的 JSON schema：输出在案件对象存储中，不含本地 docx 路径。 */
export const MANAGED_VERIFY_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: VERIFY_RESULT_COMMON_PROPERTIES,
} as const
