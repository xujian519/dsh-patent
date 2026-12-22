/** Shared case capabilities understood by managed workbench reads and commits. */

import type { CasePackageReadOptions } from '@deepseek-ai/dsh-patent-case'
import { APPLICATION_CASE_CAPABILITIES } from '@deepseek-ai/dsh-patent-core'

/** Capabilities supplied to every managed workbench projection, revision, and commit read. */
export const MANAGED_CASE_READ_OPTIONS: CasePackageReadOptions = {
  capabilities: [...APPLICATION_CASE_CAPABILITIES],
}
