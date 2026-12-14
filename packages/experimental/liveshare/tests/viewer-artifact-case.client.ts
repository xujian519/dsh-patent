/**
 * Bound for one assembled viewer artifact case.
 *
 * Each case boots the whole Web client in jsdom under coverage. The family measures 207–250 s per file
 * on the fork's four-partition coverage lane, so the bound about doubles the slowest measured cost; the
 * lane's 90 s budget sits below it, which is why every artifact case declares its own.
 */
export const ARTIFACT_MOUNT_TIMEOUT_MS = 480_000
