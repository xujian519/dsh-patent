import { describe, expect, it } from 'vitest'
import type { SessionFormatArtifact } from '@deepseek-ai/dsh-session-format'
import { SessionFormatUnsupportedMigrationError } from '@deepseek-ai/dsh-session-format'
import { restoreReleasedV4Artifact } from '@deepseek-ai/dsh-session-format-v3-to-v4'

const PRE_P02_VOCABULARY = new Set(['patent/plantask'])
const P02_VOCABULARY = new Set([...PRE_P02_VOCABULARY, 'patent/plantask-recovery'])

function recoveryArtifact(ignorable?: true): SessionFormatArtifact {
  return {
    header: {
      version: 4,
      id: 'plantask-recovery-reader',
      createdAt: 1,
      isSeeded: false,
      delegationDepth: 0,
    },
    inheritedEventCount: 0,
    events: [{
      type: 'patent/plantask-recovery',
      seq: 0,
      time: 1,
      data: { schemaVersion: 2 },
      ...(ignorable === true ? { ignorable: true } : {}),
    }],
  }
}

describe('patent plantask recovery reader compatibility', () => {
  it('refuses the required recovery event with the pre-P02 vocabulary', () => {
    const artifact = recoveryArtifact()
    expect(() => restoreReleasedV4Artifact(artifact, PRE_P02_VOCABULARY))
      .toThrow(SessionFormatUnsupportedMigrationError)
    expect(() => restoreReleasedV4Artifact(artifact, PRE_P02_VOCABULARY))
      .toThrow(/unknown event type "patent\/plantask-recovery"/)
    expect(restoreReleasedV4Artifact(artifact, P02_VOCABULARY)).toBe(artifact)
  })

  it('would only become admissible to the old vocabulary if the event violated the required marker', () => {
    const artifact = recoveryArtifact(true)
    expect(restoreReleasedV4Artifact(artifact, PRE_P02_VOCABULARY)).toBe(artifact)
  })
})
