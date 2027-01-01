// The patent-teams state directory must be identical across runs so the
// tool results and dispatch prompts carry a stable literal path. This
// cleaner runs before the patent-teams row applies, so every run starts
// with no team directory and `create` never rejects on a previous run.
import { rmSync } from 'node:fs'

export const inject = []

export function apply() {
  rmSync('/tmp/dsh-patent-team-snapshot-state', { recursive: true, force: true })
}
