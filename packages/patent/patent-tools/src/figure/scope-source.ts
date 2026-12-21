/** Read exact managed-case source bytes through one call-scoped figure tool port. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import type { SourceContentRef } from '@deepseek-ai/dsh-patent-core'

const ARTIFACT_REF_PATTERN = /^(drawing_artifact|figure_acceptance)@[0-9a-f]{64}$/
const decoder = new TextDecoder()

/**
 * Read one artifact or content-addressed case source through a managed operation scope.
 * @param scope - Operation-scoped artifact and case-object port.
 * @returns Reader that returns `undefined` when the exact source is unavailable.
 */
export function readManagedFigureSource(
  scope: CaseToolScope,
): (source: SourceContentRef) => Promise<string | undefined> {
  return async (source) => {
    try {
      if (ARTIFACT_REF_PATTERN.test(source.ref)) {
        return (await scope.artifacts.getArtifact(source.ref)).text
      }
      const digest = brandString<Parameters<CaseToolScope['readObject']>[0]>(`sha256:${source.sha256}`)
      return decoder.decode((await scope.readObject(digest)).bytes)
    } catch {
      // Integrity checks classify unavailable case content; this callback only supplies bytes.
      return undefined
    }
  }
}
