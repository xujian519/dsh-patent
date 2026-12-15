// Pins the shared atomic-writer options this package relies on: the delivery
// manifest sits beside the finished DOCX and must be replaced in one atomic
// step rather than truncated in place.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const writeFileAtomic = vi.fn(async () => {})
vi.mock('@deepseek-ai/dsh-atomic-write', () => ({ writeFileAtomic }))

const { buildFigureDeliveryManifest, serializeFigureDeliveryManifest, writeFigureDeliveryManifest } =
  await import('../src/filing/delivery-manifest.ts')

describe('writeFigureDeliveryManifest', () => {
  beforeEach(() => {
    writeFileAtomic.mockClear()
  })

  it('replaces the manifest atomically with the canonical serialization and mode 0644', async () => {
    const manifest = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [{
        figureNumber: 1,
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        artifactDigest: 'c'.repeat(64),
        sourceFigureSha256: 'd'.repeat(64),
        sourceFigureKind: 'svg',
        preparedRasterSha256: 'e'.repeat(64),
      }],
      delivery: { docxSha256: 'f'.repeat(64), media: [] },
    })
    await writeFigureDeliveryManifest('/tmp/a.figure-delivery.json', manifest)
    expect(writeFileAtomic).toHaveBeenCalledWith(
      '/tmp/a.figure-delivery.json',
      serializeFigureDeliveryManifest(manifest),
      { mode: 0o644 },
    )
  })
})
