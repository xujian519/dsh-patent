# Agent Note: Durable patent records accept Unicode ids

Status: implemented

English | [中文](2026-12-13-patent-durable-ids-unicode.zh.md)

## Problem

`JsonFileStore` writes one `<id>.json` per record and validated the id with an ASCII allowlist. The workflow run id is `<case directory name>__<manifest id>`, and workbench case directories are named `<case number>_<title>` in Chinese. Any Chinese case therefore made `saveRun` throw `Invalid runId … only [A-Za-z0-9._-] allowed`, the run JSON was never written, and `resumePaused` / `approveStageIds` had no recovery point to load. The failure was swallowed into `persistWarning` while the tool still printed the JSON path, so the loss was easy to miss. `listIds` used the same allowlist and would also have hidden such a record.

## Decision

`SAFE_ID_PATTERN` accepts any Unicode letter or number, plus combining marks, dot, underscore and hyphen; an id may not start with a dot or a combining mark. The boundary this guards is path injection, not ASCII: path separators, `..`, and hidden-file names remain rejected, and the filesystem carries Unicode names. ASCII ids keep their previous behavior. The run id stays the readable case directory name, so existing records and the session event's `runId` keep the same spelling.

## Alternatives considered

**Sanitize or hash the run id.** It would avoid the Unicode name but changes every non-ASCII run key, makes the record file unreadable, and needs a migration for existing records.

**Require ASCII case directories.** The workbench's naming convention is the product's, and the session already uses the case directory path everywhere else.

## Consequences

Chinese case names persist and list their workflow run records, so a paused run can resume. `listIds` returns the same spelling it wrote. The remaining path-injection checks are unchanged and covered by the existing negative cases plus a Chinese-id round trip.
