import { describe, expect, it, vi } from 'vitest'
import {
  assertCadAdmissionWaiver,
  assertCadReviewThread,
  assertCadSourceBundle,
  assertCadStateManifest,
  CadReviewThreadError,
  CadSourceError,
  CadStateError,
  CadWaiverError,
  cadAdmissionWaiverDigest,
  cadAdmissionWaiverRef,
  parseCadAdmissionWaiverJson,
  parseCadReviewThreadJson,
  parseCadSourceBundleJson,
  serializeCadAdmissionWaiver,
  type CadAdmissionWaiver,
  type CadReviewThread,
} from '@deepseek-ai/dsh-patent-core'

const SHA = 'a'.repeat(64)

function reviewThread(): CadReviewThread {
  return {
    schemaVersion: 1,
    threadId: 'thread-bearing-1',
    scope: { scopeType: 'case', caseId: 'case-review' },
    componentId: 'cmp_bracket',
    ruleId: 'feature-center',
    sourceBundleRef: {
      ref: `cad_source_bundle@${SHA}`,
      sha256: SHA,
      mediaType: 'application/json',
    },
    status: 'open',
    messages: [{
      authorRole: 'reviewer',
      authorLabel: '代理师',
      text: '轴承座孔中心与权利要求不一致',
      at: '2026-12-24T00:00:00.000Z',
    }],
    attachments: [{
      ref: `figure-sources/${SHA}.png`,
      sha256: SHA,
      mediaType: 'image/png',
    }],
  }
}

function validSource() {
  return {
    role: 'parameter_set' as const,
    format: 'JSON' as const,
    encoding: 'utf-8' as const,
    nameHint: 'params.json',
    content: { ref: `figure-sources/${SHA}.json`, sha256: SHA, mediaType: 'application/json' },
  }
}

function sourceBundle() {
  return {
    schemaVersion: 1 as const,
    evidenceLevel: 'authored' as const,
    scope: { scopeType: 'case' as const, caseId: 'case-source' },
    provider: { providerId: 'cad-studio', adapterVersion: '1.0.0' },
    sourceFiles: [validSource()],
    exportFiles: [{
      format: 'STEP' as const,
      unit: 'mm' as const,
      options: { schema: 'AP214' },
      content: { ref: `figure-sources/${SHA}.step`, sha256: SHA, mediaType: 'model/step' as const },
    }],
    limitations: ['仅作测试'],
  }
}

function stateManifest() {
  return {
    schemaVersion: 1 as const,
    scope: { scopeType: 'case' as const, caseId: 'case-state' },
    stateType: 'assembled' as const,
    authorParameters: { jointValues: { hinge: 0 } },
    parentBundle: {
      ref: `cad_source_bundle@${SHA}`,
      sha256: SHA,
      mediaType: 'application/json',
    },
    provider: { providerId: 'cad-studio', adapterVersion: '1.0.0' },
    derivedExport: {
      ref: `figure-sources/${SHA}.step`,
      sha256: SHA,
      mediaType: 'model/step',
    },
  }
}

function waiver(): CadAdmissionWaiver {
  return {
    schemaVersion: 1,
    scope: { scopeType: 'case', caseId: 'case-waiver' },
    target: {
      bundleSha256: SHA,
      modelSha256: SHA,
      mappingSha256: SHA,
    },
    waives: [{ checkId: 'cad-shell-closed', ruleVersion: 1 }],
    reason: '客户书面接受壳体接口开放，下一版修复',
  }
}

describe('cad_review_thread validation coverage', () => {
  it('rejects non-object values and missing or extra keys', () => {
    expect(() => { assertCadReviewThread(null) }).toThrow(CadReviewThreadError)
    expect(() => { assertCadReviewThread(null) }).toThrow(/必须是对象/u)
    const { threadId: _threadId, ...withoutThreadId } = reviewThread()
    expect(() => { assertCadReviewThread(withoutThreadId) }).toThrow(/threadId 缺失/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), extra: true }) }).toThrow(/extra 不是已支持字段/u)
  })

  it('rejects invalid text, scope, and numeric hints', () => {
    expect(() => { assertCadReviewThread({ ...reviewThread(), threadId: '' }) }).toThrow(/非空安全字符串/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), scope: null }) }).toThrow(/必须是对象/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), scope: { scopeType: 'other' } }) })
      .toThrow(/必须是 case 或 project/u)
    expect(() => {
      assertCadReviewThread({
        ...reviewThread(),
        locationHint: { point3d: [1, 2, Number.NaN] },
      })
    }).toThrow(/有限数/u)
  })

  it('accepts a project-scoped thread and hint shapes without point3d or view', () => {
    const projectThread = {
      ...reviewThread(),
      scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-1' },
      locationHint: { view: 'front' },
    }
    expect(() => { assertCadReviewThread(projectThread) }).not.toThrow()
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { pointMm: [1, 2] } })
    }).not.toThrow()
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: {} })
    }).not.toThrow()
  })

  it('rejects malformed references and prefixed reference mismatches', () => {
    expect(() => {
      assertCadReviewThread({
        ...reviewThread(),
        sourceBundleRef: {
          ref: `cad_source_bundle@${'b'.repeat(64)}`,
          sha256: SHA,
          mediaType: 'application/json',
        },
      })
    }).toThrow(/绑定相同摘要/u)
    expect(() => {
      assertCadReviewThread({
        ...reviewThread(),
        attachments: [{ ...reviewThread().attachments[0]!, ref: '../escape.png' }],
      })
    }).toThrow(/受限相对引用/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), attachments: [null] })
    }).toThrow(/必须是对象/u)
  })

  it('rejects malformed message fields and location hint arrays', () => {
    expect(() => { assertCadReviewThread({ ...reviewThread(), messages: [] }) }).toThrow(/非空数组/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), messages: [null] })
    }).toThrow(/必须是对象/u)
    const baseMessage = reviewThread().messages[0]!
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), messages: [{ ...baseMessage, authorRole: 'system' }] })
    }).toThrow(/agent 或 reviewer/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), messages: [{ ...baseMessage, authorRole: 1 }] })
    }).toThrow(/agent 或 reviewer/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), messages: [{ ...baseMessage, at: 'not-a-date' }] })
    }).toThrow(/ISO 8601/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { point3d: 'x' } })
    }).toThrow(/三个有限数/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { point3d: [1, 2] } })
    }).toThrow(/三个有限数/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { pointMm: 'x' } })
    }).toThrow(/两个有限数/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { pointMm: [1] } })
    }).toThrow(/两个有限数/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), locationHint: { pointMm: [1, 'x'] } })
    }).toThrow(/有限数/u)
  })

  it('rejects version, status, attachment, receipt, and parent digest violations', () => {
    const { schemaVersion: _schemaVersion, ...withoutVersion } = reviewThread()
    expect(() => { assertCadReviewThread(withoutVersion) }).toThrow(/schemaVersion 缺失/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), schemaVersion: 2 }) }).toThrow(/只支持 1/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), status: 'pending' }) })
      .toThrow(/必须是 open、addressed、closed、invalidated/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), status: 1 }) }).toThrow(/必须是 open/u)
    expect(() => { assertCadReviewThread({ ...reviewThread(), attachments: 'x' }) }).toThrow(/必须是数组/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), resolutionReceiptRef: 'not-a-receipt' })
    }).toThrow(/figure_review@/u)
    expect(() => {
      assertCadReviewThread({ ...reviewThread(), parentRevisionSha256: 'short' })
    }).toThrow(/完整 64 位摘要/u)
    expect(() => { parseCadReviewThreadJson('{') }).toThrow(/不是合法 JSON/u)
  })

  it('accepts valid mapping and state references bound to their digests', () => {
    expect(() => {
      assertCadReviewThread({
        ...reviewThread(),
        mappingRef: {
          ref: `cad_mapping_resolution@${SHA}`,
          sha256: SHA,
          mediaType: 'application/json',
        },
        stateRef: {
          ref: `cad_state_manifest@${SHA}`,
          sha256: SHA,
          mediaType: 'application/json',
        },
      })
    }).not.toThrow()
  })
})

describe('cad_source_bundle validation coverage', () => {
  it('rejects non-objects, invalid strings, arrays, and choice types', () => {
    expect(() => { assertCadSourceBundle(null) }).toThrow(CadSourceError)
    expect(() => { assertCadSourceBundle(null) }).toThrow(/source 必须是对象/u)
    expect(() => {
      assertCadSourceBundle({ ...sourceBundle(), provider: { providerId: '', adapterVersion: '1' } })
    }).toThrow(/非空字符串/u)
    expect(() => { assertCadSourceBundle({ ...sourceBundle(), sourceFiles: 'x' }) }).toThrow(/必须是数组/u)
    expect(() => { assertCadSourceBundle({ ...sourceBundle(), evidenceLevel: 1 }) })
      .toThrow(/必须是字符串/u)
  })

  it('accepts arrays, objects, and primitives in export options and rejects unsafe values', () => {
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        exportFiles: [{
          ...sourceBundle().exportFiles[0]!,
          options: {
            list: [1, 'text', null, true, { nested: 2 }],
            flag: false,
            label: 'AP214',
            nothing: null,
          },
        }],
      })
    }).not.toThrow()
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        exportFiles: [{
          ...sourceBundle().exportFiles[0]!,
          options: { bad: Number.NaN },
        }],
      })
    }).toThrow(/有限数/u)
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        exportFiles: [{
          ...sourceBundle().exportFiles[0]!,
          options: { bad: undefined },
        }],
      })
    }).toThrow(/必须是 JSON 值/u)
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        exportFiles: [{
          ...sourceBundle().exportFiles[0]!,
          options: { ['bad\u0000key']: 1 },
        }],
      })
    }).toThrow(/键包含控制字符/u)
  })

  it('rejects mismatched non-FCStd encoding, missing versions, and reference-only claims', () => {
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        sourceFiles: [{ ...validSource(), encoding: 'binary' }],
      })
    }).toThrow(/JSON 必须是 utf-8/u)
    const { schemaVersion: _schemaVersion, ...withoutVersion } = sourceBundle()
    expect(() => { assertCadSourceBundle(withoutVersion) }).toThrow(/schemaVersion 缺失/u)
    expect(() => {
      assertCadSourceBundle({
        ...sourceBundle(),
        evidenceLevel: 'reference-only',
        sourceFiles: [],
        exportFiles: sourceBundle().exportFiles,
        limitations: ['仅作参考'],
      })
    }).toThrow(/reference-only/u)
  })

  it('reports a non-Error JSON.parse failure reason', () => {
    const spy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      throw 'boom'
    })
    try {
      expect(() => parseCadSourceBundleJson('{}')).toThrow(/boom/u)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('cad_state_manifest validation coverage', () => {
  it('rejects non-objects, blank scope text, control chars, and invalid scope types', () => {
    expect(() => { assertCadStateManifest(null) }).toThrow(CadStateError)
    expect(() => { assertCadStateManifest(null) }).toThrow(/state 必须是对象/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        scope: { scopeType: 'case', caseId: '' },
      })
    }).toThrow(/非空字符串/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        scope: { scopeType: 'case', caseId: 'bad\u0000case' },
      })
    }).toThrow(/控制字符/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        scope: { scopeType: 'other' },
      })
    }).toThrow(/必须是 case 或 project/u)
  })

  it('accepts a project-scoped manifest and a managed derived export reference', () => {
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-1' },
        derivedExport: { ref: `sha256:${SHA}`, sha256: SHA, mediaType: 'application/octet-stream' },
      })
    }).not.toThrow()
  })

  it('validates every JSON value kind in author parameters', () => {
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        authorParameters: {
          nothing: null,
          text: 'value',
          flag: true,
          list: [1, 'x', null, { inner: false }],
        },
      })
    }).not.toThrow()
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        authorParameters: { bad: undefined },
      })
    }).toThrow(/必须是 JSON 值/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        authorParameters: { ['bad\u0000key']: 1 },
      })
    }).toThrow(/authorParameters 的键不能包含控制字符/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        authorParameters: { nested: { ['bad\u0000key']: 1 } },
      })
    }).toThrow(/键包含控制字符/u)
  })

  it('accepts a provider kernel and rejects malformed parent and derived references', () => {
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        provider: {
          providerId: 'cad-studio',
          adapterVersion: '1.0.0',
          kernel: { name: 'OpenCascade', version: '7.7' },
        },
      })
    }).not.toThrow()
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        parentBundle: { ...stateManifest().parentBundle, sha256: 'short' },
      })
    }).toThrow(/完整 64 位摘要/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        parentBundle: { ...stateManifest().parentBundle, mediaType: 'model/step' },
      })
    }).toThrow(/application\/json/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        derivedExport: { ...stateManifest().derivedExport, ref: '../escape.step' },
      })
    }).toThrow(/受限相对引用/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        derivedExport: { ...stateManifest().derivedExport, sha256: 'short' },
      })
    }).toThrow(/完整 64 位摘要/u)
  })

  it('accepts legacy iges and brep derived exports and rejects media mismatches', () => {
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        derivedExport: {
          ref: `figure-sources/${SHA}.iges`,
          sha256: SHA,
          mediaType: 'model/iges',
        },
      })
    }).not.toThrow()
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        derivedExport: {
          ref: `figure-sources/${SHA}.brep`,
          sha256: SHA,
          mediaType: 'application/octet-stream',
        },
      })
    }).not.toThrow()
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        derivedExport: {
          ref: `figure-sources/${SHA}.step`,
          sha256: SHA,
          mediaType: 'model/iges',
        },
      })
    }).toThrow(/step 的媒体类型必须是 model\/step/u)
  })

  it('rejects a missing version and a control-character key at the manifest level', () => {
    const { schemaVersion: _schemaVersion, ...withoutVersion } = stateManifest()
    expect(() => { assertCadStateManifest(withoutVersion) }).toThrow(/schemaVersion 缺失/u)
    expect(() => {
      assertCadStateManifest({
        ...stateManifest(),
        authorParameters: { ['bad\u0000key']: 1 },
      })
    }).toThrow(/authorParameters 的键不能包含控制字符/u)
  })
})

describe('cad_admission_waiver validation coverage', () => {
  it('rejects non-objects, missing or extra fields, and invalid text or digests', () => {
    expect(() => { assertCadAdmissionWaiver(null) }).toThrow(CadWaiverError)
    expect(() => { assertCadAdmissionWaiver(null) }).toThrow(/waiver 必须是对象/u)
    const { reason: _reason, ...withoutReason } = waiver()
    expect(() => { assertCadAdmissionWaiver(withoutReason) }).toThrow(/reason 缺失/u)
    expect(() => { assertCadAdmissionWaiver({ ...waiver(), extra: true }) }).toThrow(/extra 不是已支持字段/u)
    expect(() => { assertCadAdmissionWaiver({ ...waiver(), reason: '' }) }).toThrow(/非空安全字符串/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        target: { ...waiver().target, bundleSha256: 'short' },
      })
    }).toThrow(/完整 64 位摘要/u)
  })

  it('accepts project scope and rejects unknown scope types', () => {
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        scope: { scopeType: 'project', matterId: 'matter-1', projectId: 'project-1' },
      })
    }).not.toThrow()
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        scope: { scopeType: 'other' },
      })
    }).toThrow(/必须是 case 或 project/u)
  })

  it('rejects version, rule version, duplicate, and validUntil violations', () => {
    const { schemaVersion: _schemaVersion, ...withoutVersion } = waiver()
    expect(() => { assertCadAdmissionWaiver(withoutVersion) }).toThrow(/schemaVersion 缺失/u)
    expect(() => { assertCadAdmissionWaiver({ ...waiver(), schemaVersion: 2 }) }).toThrow(/只支持 1/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        waives: [{ checkId: 'cad-shell-closed', ruleVersion: '1' }],
      })
    }).toThrow(/ruleVersion 必须是正整数/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        waives: [{ checkId: 'cad-shell-closed', ruleVersion: 0 }],
      })
    }).toThrow(/ruleVersion 必须是正整数/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        waives: [
          { checkId: 'cad-shell-closed', ruleVersion: 1 },
          { checkId: 'cad-shell-closed', ruleVersion: 1 },
        ],
      })
    }).toThrow(/重复/u)
    expect(() => {
      assertCadAdmissionWaiver({ ...waiver(), validUntil: '2026-12-24' })
    }).toThrow(/带时间的 ISO 8601/u)
    expect(() => {
      assertCadAdmissionWaiver({ ...waiver(), validUntil: '2026-12-24Tnot-a-date' })
    }).toThrow(/带时间的 ISO 8601/u)
    expect(() => { parseCadAdmissionWaiverJson('{') }).toThrow(/不是合法 JSON/u)
  })

  it('rejects empty waives and wildcard check ids', () => {
    expect(() => { assertCadAdmissionWaiver({ ...waiver(), waives: [] }) }).toThrow(/非空数组/u)
    expect(() => { assertCadAdmissionWaiver({ ...waiver(), waives: 'x' }) }).toThrow(/非空数组/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        waives: [{ checkId: '*', ruleVersion: 1 }],
      })
    }).toThrow(/不能使用通配符/u)
    expect(() => {
      assertCadAdmissionWaiver({
        ...waiver(),
        waives: [{ checkId: 'CAD-Shell', ruleVersion: 1 }],
      })
    }).toThrow(/不能使用通配符/u)
  })

  it('accepts a valid validUntil and round-trips serialized waiver helpers', () => {
    const record: CadAdmissionWaiver = { ...waiver(), validUntil: '2026-12-31T00:00:00.000Z' }
    expect(() => { assertCadAdmissionWaiver(record) }).not.toThrow()
    const serialized = serializeCadAdmissionWaiver(record)
    expect(parseCadAdmissionWaiverJson(serialized)).toEqual(record)
    expect(cadAdmissionWaiverDigest(record)).toMatch(/^[0-9a-f]{64}$/u)
    expect(cadAdmissionWaiverRef(record)).toBe(`cad_admission_waiver@${cadAdmissionWaiverDigest(record)}`)
  })
})
