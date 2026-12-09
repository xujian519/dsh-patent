---
kind: upgrade-guide
description: "PatentTeams now keeps team state under `<DSH_HOME>/patent-teams` instead of the captain's workspace."
---

# PatentTeams state root moves out of the workspace

English | [中文](guide.zh.md)

## Change

The default `stateDir` of `@deepseek-ai/dsh-patent-teams` no longer names a directory inside the captain's workspace. An empty `stateDir` (the new default) resolves to `<DSH_HOME>/patent-teams`; an absolute value is used as-is; a relative value still resolves under the workspace for compatibility. Team state therefore moves from `<workspace>/.patent-teams/<teamId>/` to `<DSH_HOME>/patent-teams/<teamId>/`.

The move keeps `team.json` outside the workspace-write sandbox. Every member keeps `write`, `edit`, and `bash`, and those tools may modify files only under the session workspace; a state root inside it would let a member edit `team.json` directly and bypass attempt capabilities, task transitions, and the quality gate. A lookup that misses the configured root but finds `<workspace>/.patent-teams` now names the old directory in its error instead of reporting only that no team exists.

`DSH_PERMISSION_MODE=danger-full-access` removes the sandbox, so the protection depends on the workspace-write default.

## Migration

1. Move each existing `<workspace>/.patent-teams` directory to `<DSH_HOME>/patent-teams` (default `~/.dsh/patent-teams`). Keep the team subdirectories and `retired-members.json` as they are.
2. To keep the old location deliberately, set `stateDir: .patent-teams` explicitly; that restores `<workspace>/.patent-teams` and gives up the sandbox protection.
3. Reopen the captain session and run `patent_teams_status`; it must find the team under the new root. A missed lookup that still finds the old directory reports it by path.
