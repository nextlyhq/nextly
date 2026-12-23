---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

A site's releases and an entry's version history can now be read and worked from the terminal, through the same services the admin uses, as the person who runs the command.

- `nextly releases list`, `releases get <id>`, `releases create --name <name>`, `releases add <release> <collection> <id>...`, `releases schedule <id> --at <instant> --timezone <zone>` and `releases publish <id>`. Scheduling and publishing a release change the live site, so both are `critical` and wait for a person's approval on a live site. Their `--dry-run` lists every entry and names each one the release's readiness check would stop, with the reason; an entry the person may not read is counted, never named.
- `nextly versions list <collection> <id>` lists an entry's versions, newest first, with when each was made and who made it. `nextly versions restore <collection> <id> <n>` makes the entry's draft hold version n's values and never publishes; what is live stays as it is.
- The versions commands need the collection's own permission: `read-<collection>` to list, `update-<collection>` to restore. A person without it is refused before anything is read, and the refusal names the exact permission. Operations declare this with a new experimental permission kind, `collection-entry`, which only Nextly's own versions commands may use; `nextly commands --json` shows its action beside its reason.
