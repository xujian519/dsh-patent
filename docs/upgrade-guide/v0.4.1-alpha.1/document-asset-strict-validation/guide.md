---
kind: upgrade-guide
description: "Document style, template, and work-calendar assets now fail to load on unknown fields, explicit nulls, unreachable disclaimer keys, or invalid variable names."
---

# Custom document assets reject malformed fields

English | [中文](guide.zh.md)

## Change

Three asset loaders previously ignored some malformed input; each now fails the load with the file and field named. Shipped assets are unchanged.

- Style assets under `styleDirs` reject unknown top-level or nested fields, explicit `null` values, and disclaimer keys that no category, `<domain>_analysis` fallback, or `generated_content` fallback can select.
- Template assets under `templateDirs` reject unknown top-level or `vars` fields other than the ignored legacy `extends`, `shared_vars`, and `changelog` keys, and reject variable names containing braces or line breaks.
- Work calendars under `calendarDir` reject unknown top-level or year fields and explicit `null` holiday or workday lists.

This affects deployments that mount custom style, template, or calendar directories containing typos, `null` placeholders, or undocumented fields.

## Migration

1. In each custom style file, remove or correct unknown keys, omit fields instead of writing `null`, and make every disclaimer key selectable by a known category, `<domain>_analysis`, or `generated_content`; for example, rename a legal opinion disclaimer to `legal_opinion`.
2. In each custom template file, remove unknown fields, keep only declared `vars` fields, and rename variables so their names contain no `{`, `}`, or line breaks.
3. In each custom calendar file, remove unknown fields and replace a `null` holiday or workday list with `[]` or omit it.
4. Start the profile that mounts these directories. Confirm no asset load error names a file and field.
