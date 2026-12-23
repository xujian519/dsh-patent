---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-patent-index-asset` is renamed to `@deepseek-ai/dsh-index-asset` and moves to `packages/law/index-asset`."
---

# Shipped-index asset library moves to `law` as `@deepseek-ai/dsh-index-asset`

English | [中文](guide.zh.md)

## Change

The shipped-index YAML asset library moved from the patent domain to the domain-neutral law group: the published package name changed from `@deepseek-ai/dsh-patent-index-asset` to `@deepseek-ai/dsh-index-asset`, and its source directory moved from `packages/patent/patent-index-asset` to `packages/law/index-asset`. Its exported readers, error type, and package entry point are unchanged, and `@deepseek-ai/dsh-patent-law`, `@deepseek-ai/dsh-patent-fees`, and `@deepseek-ai/dsh-legal-law` now depend on the new name.

Anyone who imports the library, references its source path, or installs it directly is affected.

## Migration

1. Replace `@deepseek-ai/dsh-patent-index-asset` with `@deepseek-ai/dsh-index-asset` in `package.json` dependencies and TypeScript or JavaScript imports.
2. Update repository path references from `packages/patent/patent-index-asset` to `packages/law/index-asset`, including `tsconfig` project references.
3. Run `pnpm install` and your typecheck; imports of the unchanged exported symbols, such as `parseYamlMapping`, `readString`, `readArticleEntries`, and `IndexAssetError`, resolve from the new package name.
