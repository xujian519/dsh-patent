---
kind: upgrade-guide
description: "The patent artifact subpath adds createArtifactStore(rootDir) and a case-outside-root error code; the artifact API version is now 4."
---

# Patent artifact store confines the case directory to a root

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-workflow/artifacts` adds `createArtifactStore(rootDir)`, which returns the four read and write operations (`putArtifact`, `putContentAddressed`, `getArtifact`, `listArtifacts`) confined to a case root. A `caseDir` outside that root, including one reached through a symlink at the directory itself, is rejected with the new `ArtifactErrorCode` member `case-outside-root`. `createUnconfinedArtifactStore()` is the explicit opt-out, which is what deployments with `allowCasePath: true` use.

`ARTIFACT_API_VERSION` is now 4.

The patent tools already route their artifact reads and writes through the confined store: `patent_workflow_run`, `flexible_plan`, `verify_patent_figure`, `record_figure_review`, `build_pdir_figure_artifact`, and the workflow artifact collector. Tool behavior and configuration keys are unchanged.

## Migration

1. A consumer that switches exhaustively over `ArtifactErrorCode` must add `case-outside-root`. Map it to an invalid-input failure: it means the caller supplied a case directory outside the deployment's case root.
2. A consumer that writes artifacts with a caller-supplied `caseDir` should construct the store with `createArtifactStore(caseRoot)` and call the operations on the instance. The free functions remain exported and unchanged.
3. A deployment that allows path-form case ids constructs `createUnconfinedArtifactStore()` instead; no configuration change is required, and its previous behavior is preserved.
