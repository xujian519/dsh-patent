---
kind: upgrade-guide
description: "Patent-case materialization and workspace-file reads now require POSIX directory descriptors and fail closed on Windows."
---

# Patent-case materialization requires POSIX directory descriptors

English | [中文](guide.zh.md)

## Change

`materializeCaseRevision`, `captureCaseExternalChange`, and workspace-file observations in `@deepseek-ai/dsh-patent-case` now resolve paths from the canonical workspace root through no-follow directory descriptors (`openat` on macOS and Linux). They previously checked symlinks with path-based `realpath` calls before publishing or reading.

On Windows, these operations no longer fall back to path-based checks: `materializeCaseRevision` throws a `PatentCaseProtocolError` with code `SERVICE_UNAVAILABLE`, `captureCaseExternalChange` fails with `SERVICE_UNAVAILABLE`, and `readCaseMaterializations` reports affected files as `unreadable`. macOS and Linux behavior is otherwise unchanged except that symlink escapes and path-component races now fail closed through the descriptors.

## Migration

1. Run case materialization and external-change capture on macOS or Linux, where POSIX directory descriptors are available.
2. On Windows, keep using `readCaseProjection` and `readCaseRevision` to inspect case packages, and avoid calling `materializeCaseRevision` or `captureCaseExternalChange`.
3. Confirm on a supported host that materializing a ready revision creates its binding and readable file; on Windows, expect `SERVICE_UNAVAILABLE` from materialization instead of a readable file.
