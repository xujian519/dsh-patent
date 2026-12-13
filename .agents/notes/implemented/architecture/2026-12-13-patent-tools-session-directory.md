# Agent Note: Patent tools resolve relative paths against the session working directory

Status: implemented

English | [中文](2026-12-13-patent-tools-session-directory.zh.md)

## Problem

A packaged desktop app starts its runtime in the profile directory, so `process.cwd()` is not the workspace a Session edits. The patent tools resolved relative case ids, output directories, artifact paths and figure paths against that process directory. A drafting run therefore wrote the filing DOCX, figures and workflow run records under `~/.dsh/profiles/<profile>/`, copied the DOCX into the case by hand, and failed `matter_log_append` on a relative case directory with `ENOENT`. `verify_patent_filing` could not find the file it had just built. The figure tools resolved their case root to `sandboxPolicy.workspaceRoot`, which in the desktop app is the profile, not the patent work root.

## Decision

Every model-facing patent tool takes the same path base as `read` and `write`: an explicit `cwd` (`outputDir` for outputs) wins, otherwise the calling session's working directory from the `workingDirectory` service, then the session header's cwd, then `process.cwd()` for a library call without an Agent. The composition roots build this resolver once and pass it to each tool; tool bodies call `callCwd` instead of reading `process.cwd()`.

The figure tools' `caseWorkRoot` is now only `Config.workbenchCaseRoot`. It no longer falls back to `sandboxPolicy.workspaceRoot`, which is the app profile in a packaged deployment. Case lookup accepts the workbench's `<case number>_<title>` directory for a bare case number when the match is unique; two or more matches stay unresolved. The delivery gate canonicalizes both spellings to the leading case number.

## Alternatives considered

**Require `workbenchCaseRoot` in every deployment.** It fixes configured deployments, but a deployment without it still writes to the process directory, and the desktop app does not configure it.

**Change the desktop host's process directory per Session.** Concurrent Sessions have different workspaces, and a process has one current directory.

**Keep the `workspaceRoot` fallback for figures.** That root is the app's profile in a packaged app, not a patent work root; the fallback is the reported defect.

## Consequences

A relative path lands in the case the Session is editing, and an explicit `outputDir` or `workbenchCaseRoot` still takes precedence. A call without an Agent keeps the old process-directory behavior. The move is externally visible for anyone who read the old location, so it ships with an upgrade guide. `verify_deliverable` already resolved this way; the other tools now match it.
