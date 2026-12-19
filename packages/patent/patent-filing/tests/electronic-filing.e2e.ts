// Real subprocess end to end for electronic conversion readback: uses the packaged
// Pillow comparison script to compare PNG references from our filing pipeline with
// JPG images in an official-format package. Skips when the host has no Python/Pillow.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { findPython } from '@deepseek-ai/dsh-patent-filing'
import { buildElectronicDeliveryReport } from '../src/filing/electronic/delivery-report.ts'
import { verifyElectronicFilingPackage } from '../src/filing/electronic/compare.ts'
import { createPythonImageComparator } from '../src/filing/electronic/python-image-compare.ts'
import { fixtureDocx } from './docx-fixture.ts'

const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'electronic-filing')
const EDITED = join(FIXTURE_ROOT, 'invention-edited')
const UM = join(FIXTURE_ROOT, 'utility-model-two-figures')

function enginePython(): string | undefined {
  const candidate = findPython()
  if (candidate === undefined) return undefined
  const probe = spawnSync(candidate, ['-c', 'from PIL import Image'], { timeout: 10_000 })
  return probe.status === 0 ? candidate : undefined
}

const interpreter = enginePython()

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([length, typeBuffer, data, checksum])
}

function solidPng(width: number, height: number, color: readonly [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + width * 3)
  row[0] = 0
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = color[0]
    row[2 + x * 3] = color[1]
    row[3 + x * 3] = color[2]
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const META = {
  caseNumber: 'CN-2026-1',
  title: '',
  applicant: '示例申请人',
  inventor: '示例发明人',
  agent: '示例代理机构',
  date: '2026-12-19',
}

function editedDraft(reference: string): SpecDraft {
  return {
    meta: { ...META, title: '一种控制装置' },
    claims: [
      '一种控制装置，其特征在于，包括控制器与传感器。',
      '根据权利要求1所述的控制装置，其特征在于，所述控制器连接所述传感器。',
    ],
    abstract: ['本发明公开一种控制装置，包括控制器与传感器。'],
    figureFiles: [reference],
    abstractFigure: '1',
    patentType: 'invention',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及自动控制技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有控制装置缺少部件对应表。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种控制装置，包括控制器与传感器。' }],
      drawingDescriptions: [{ kind: 'list', items: ['控制装置的框图'] }],
      embodiment: [
        { kind: 'paragraph', text: '实施例中，控制器连接传感器。' },
        { kind: 'table', name: '部件标记表', header: ['部件', '标记'], rows: [['控制器', '1']] },
      ],
    },
  }
}

function utilityDraft(): SpecDraft {
  return {
    meta: { ...META, title: '一种安装座' },
    claims: [
      '一种安装座，其特征在于，包括壳体与弹簧。',
      '根据权利要求1所述的安装座，其特征在于，所述壳体上设有限位套。',
    ],
    abstract: ['本发明公开了一种安装座，包括壳体与弹簧。'],
    figureFiles: [join(UM, '100003', '0001.jpg'), join(UM, '100003', '0002.jpg')],
    abstractFigure: '2',
    patentType: 'utility_model',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及机械安装技术领域，具体涉及一种安装座。' }],
      background: [{ kind: 'paragraph', text: '现有安装座缺少限位结构，弹簧容易偏斜。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种安装座，包括壳体与弹簧，能够限制弹簧偏斜。' }],
      drawingDescriptions: [{ kind: 'list', items: ['安装座的示意图', '安装座的剖视图'] }],
      embodiment: [{ kind: 'paragraph', text: '实施例中，安装座包括壳体与弹簧，壳体上设有限位套。' }],
    },
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function formalManifest(docxSha: string, mediaSha: string): Record<string, unknown> {
  return {
    version: 3,
    caseId: 'CN-2026-1',
    deliveryProfile: 'formal',
    draftDigest: `sha256:${'a'.repeat(64)}`,
    filingReviewRef: `filing_review@${'b'.repeat(64)}`,
    signingReceiptRef: `figure_review@${'c'.repeat(64)}`,
    docxSha256: docxSha,
    media: [{ name: 'word/media/image1.png', sha256: mediaSha }],
    generatedBy: { tool: 'build_patent_filing', version: '0.3.0-rc.4' },
    figures: [{
      figureNumber: 1,
      acceptanceRef: `figure_acceptance@${'d'.repeat(64)}`,
      artifactRef: `drawing_artifact@${'e'.repeat(64)}`,
      artifactDigest: 'f'.repeat(64),
      sourceFigureSha256: '1'.repeat(64),
      sourceFigureKind: 'raster',
      preparedRasterSha256: mediaSha,
      evidenceGrade: 'pdir',
    }],
    verification: { passed: true, errors: [] },
    abstractFigureNumber: 1,
    placements: [
      { order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 },
      { order: 1, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 100, heightMm: 75, areaWidthMm: 145, areaHeightMm: 200 },
    ],
  }
}

describe.skipIf(interpreter === undefined)('electronic conversion readback end to end', () => {
  const work: string[] = []
  afterAll(async () => {
    for (const dir of work) await rm(dir, { recursive: true, force: true })
  })

  it('compares PNG references with official JPG images using the packaged Pillow script', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-elec-e2e-'))
    work.push(dir)
    const subprocess = new LocalSubprocessRuntime(new Context())
    const comparator = createPythonImageComparator({ subprocess, timeoutMs: 30_000 })
    const referencePath = join(dir, 'white.png')
    const blackPath = join(dir, 'black.png')
    const white = solidPng(30, 20, [255, 255, 255])
    writeFileSync(referencePath, white)
    writeFileSync(blackPath, solidPng(30, 20, [0, 0, 0]))
    const candidate = new Uint8Array(readFileSync(join(UM, '100003', '0001.jpg')))
    const same = await comparator({
      reference: { figureNumber: 1, path: referencePath, bytes: new Uint8Array(white) },
      candidate: { figureNumber: 1, book: '100003', file: '0001.jpg', entryPath: '100003/0001.jpg', node: 'figure[1]/img[1]', line: 1, declaredFormat: 'jpg', bytes: candidate },
    })
    expect(same.status).toBe('same')
    const different = await comparator({
      reference: { figureNumber: 1, path: blackPath, bytes: solidPng(30, 20, [0, 0, 0]) },
      candidate: { figureNumber: 1, book: '100003', file: '0001.jpg', entryPath: '100003/0001.jpg', node: 'figure[1]/img[1]', line: 1, declaredFormat: 'jpg', bytes: candidate },
    })
    expect(different.status).toBe('different')
  })

  it('reads an official-format package against PNG references and reports the three stages', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-elec-e2e-doc-'))
    work.push(dir)
    const subprocess = new LocalSubprocessRuntime(new Context())
    const gray = solidPng(40, 30, [245, 245, 245])
    const docx = fixtureDocx({ figures: [{ bytes: gray, widthMm: 100, heightMm: 75 }], abstractFigureNumber: 1 })
    const docxPath = join(dir, '申请文件.docx')
    writeFileSync(docxPath, docx)
    writeFileSync(join(dir, '申请文件.figure-delivery.json'), JSON.stringify(formalManifest(sha256(docx), sha256(gray))))
    const viewPath = join(dir, 'official-view.txt')
    writeFileSync(viewPath, '官方 XML 检查视图')
    const draft = editedDraft(join(EDITED, '100003', '0001.jpg'))
    const comparison = await verifyElectronicFilingPackage({
      draft,
      packagePath: EDITED,
      referenceImages: [{ figureNumber: 1, bytes: new Uint8Array(gray) }],
      imageComparator: createPythonImageComparator({ subprocess, timeoutMs: 30_000 }),
    })
    expect(comparison.status).toBe('passed')
    const report = await buildElectronicDeliveryReport({
      draft,
      docxPath,
      packagePath: EDITED,
      conversion: { tool: 'WORD转XML编辑器', version: 'V4.3_2_20261125', platform: 'Windows' },
      verificationView: { path: viewPath, toolVersion: 'V4.3_2_20261125' },
      manualReview: { reviewer: '示例代理师', decision: 'accepted', packageDigest: comparison.packageDigest },
      imageComparator: createPythonImageComparator({ subprocess, timeoutMs: 30_000 }),
    })
    expect(report.stages.formalDocument.status).toBe('complete')
    expect(report.stages.electronicCheck.status).toBe('passed')
    expect(report.stages.manualSubmission.status).toBe('awaiting_manual_submission')
    expect(report.electronicReady).toBe(true)
  })

  it('reads the utility-model package with PNG references for both figures', async () => {
    const subprocess = new LocalSubprocessRuntime(new Context())
    const draft = utilityDraft()
    const result = await verifyElectronicFilingPackage({
      draft,
      packagePath: UM,
      referenceImages: [
        { figureNumber: 1, bytes: new Uint8Array(solidPng(30, 20, [255, 255, 255])) },
        { figureNumber: 2, bytes: new Uint8Array(solidPng(20, 30, [220, 220, 220])) },
      ],
      imageComparator: createPythonImageComparator({ subprocess, timeoutMs: 30_000 }),
    })
    expect(result.status).toBe('passed')
  })
})
