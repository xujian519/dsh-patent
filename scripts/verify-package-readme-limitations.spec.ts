import { describe, expect, it } from 'vitest'
import type { MarkdownProseLine } from './markdown.ts'
import { staleClientSurfaceErrors } from './verify-package-readme-limitations.ts'

function section(...raw: string[]): MarkdownProseLine[] {
  return raw.map((line, index) => ({ index: index + 10, raw: line }))
}

const README = 'packages/patent/patent-writing/README.md'
const CONSUMER = 'packages/client/ui-patent-writing'

describe('package README limitations client-surface freshness', () => {
  it('rejects a bullet that claims no client surface while a client package depends on the package', () => {
    expect(staleClientSurfaceErrors(
      README,
      section('- **No client surface yet** — no writing workbench UI consumes it yet; the next UI capability will add the client package.'),
      [CONSUMER],
    )).toEqual([
      `${README}:10: this bullet states that no client surface consumes the package, but a client package declares a dependency on it: ${CONSUMER} — describe the shipped client surface and how a deployment enables it`,
    ])
  })

  it('rejects the Chinese absence claim', () => {
    expect(staleClientSurfaceErrors(
      README,
      section('- **尚无客户端界面** — 尚无撰写工作台 UI 消费它。'),
      [CONSUMER],
    )).toHaveLength(1)
  })

  it('accepts the absence claim when no client package depends on the package', () => {
    expect(staleClientSurfaceErrors(
      'packages/example/example/README.md',
      section('- **No client surface** — the service is Host-only.'),
      [],
    )).toEqual([])
  })

  it('accepts a bullet that describes the shipped client surface', () => {
    expect(staleClientSurfaceErrors(
      README,
      section('- **Client view is opt-in** — the writing view lives in `@deepseek-ai/dsh-client-ui-patent-writing` and reads this service through the `patentWriting` Remote namespace.'),
      [CONSUMER],
    )).toEqual([])
  })

  it('ignores an indented sub-bullet', () => {
    expect(staleClientSurfaceErrors(
      README,
      section('- **Managed case packages only** — the service requires `ctx.patentCase`.', '  - No client UI for the legacy directory layout.'),
      [CONSUMER],
    )).toEqual([])
  })
})
