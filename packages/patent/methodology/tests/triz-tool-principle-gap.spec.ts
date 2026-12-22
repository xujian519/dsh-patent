// The shipped matrix only contains principle numbers 1-40 and every one of
// those resolves, so the tool's undefined-principle guard is unreachable
// through real data. Mock the data seam to prove the tool reports an unknown
// principle id as a data error instead of silently misreporting a matrix gap.
import { describe, expect, it, vi } from 'vitest'
import { execute, setupPlugin, text } from './support.ts'

vi.mock('../src/data.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/data.ts')>()
  return {
    ...actual,
    lookupMatrixCell: vi.fn(() => [999]),
    principleById: vi.fn(() => undefined),
  }
})

describe('triz tool with an unresolvable principle id from the data seam', () => {
  it('fails loudly instead of misreporting an empty matrix gap', async () => {
    const host = await setupPlugin()
    const result = await execute(host, 'triz', { improving: 14, worsening: 1 }, 'unknown-principle')
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ name: 'TrizToolError', code: 'triz_data_invalid' })
    expect(text(result)).toContain('unknown inventive principles: 999')
  })
})
