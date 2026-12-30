---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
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
"@nextlyhq/plugin-ai": patch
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

`nextly agents setup` (experimental) sets up the coding tools in use in a project. For Claude Code, Grok Build (formerly Cursor) and Codex it writes the tool's project MCP file (`.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`) with a `nextly` server that runs `npx --no nextly@<the project's version> mcp`, the project's own installed `nextly mcp`, never a version fetched at run time or one installed globally, and adds `@nextlyhq/plugin-mcp` as a development dependency at exactly the project's version of `nextly`. Where the tool honours a project's own permission rules it writes them too, from what each operation declares: allow rules for the commands that change nothing and show nothing the site holds, in each spelling that runs only the project's installed copy (`npx --no nextly`, `pnpm exec nextly`, `yarn nextly`, `bun run nextly`) and never one that fetches, and ask rules for the commands that change a live site and for the local server's risky tools (`.claude/settings.json`, Grok Build's read-only allow list in `.cursor/permissions.json`, `.codex/rules/nextly.rules`). Gemini CLI and Antigravity get nothing, and the plan says why. One question shows every file, entry and rule first. Nextly records exactly what it wrote in `.nextly-agents.json`, committed beside the tools' files, and changes only those entries: a rule or server the person wrote is never changed or taken out, a file it can't read safely is left alone with what to add by hand, and nothing is written through a link or outside the project. `--refresh` brings what Nextly set up before up to date; `nextly upgrade` runs it with the new release after the packages move, and `nextly plugins add` runs it once a plugin is added, each printing the rules it changed and the files it left alone, and carrying them in its `--json` document as `codingTools`. `nextly upgrade --dry-run` lists that refresh as a step after the packages' moves, and the upgrade names the database step last, after it. A refresh stopped part way ends the run as interrupted, its last line naming the refresh to run again and, after an upgrade, the database step. Setup passes `--config` on to each entry and keeps it on the record, and refuses one outside the project. Where `nextly` is upgraded another way and the entries are left on the old version, a development start, `nextly build`, `nextly info` and `nextly agents setup` say so, with the refresh that fixes it. The agent guide a new project gets, and the installer's next steps, spell the project's own runner so they match those rules: `npx --no nextly` with npm, and `bun run nextly` with Bun. Which operations a door serves to agents as tools, and the highest risk level a run of one can reach, are one rule each in core, published as `nextly/agent-tools` (`servedOnDoor` and `highestLevel`, `@experimental`): `@nextlyhq/plugin-mcp`'s server builds a door's tools and their hints by them and `nextly agents setup` writes the risky-tool rules by them. Stopping `nextly agents setup` or `nextly mcp` while it installs the package ends it as interrupted (exit 130), with no coding tool's file written. Six new codes come with it: `AGENTS_SETUP_NEEDS_APPROVAL`, `AGENTS_TOOL_UNKNOWN`, `AGENTS_NOT_A_PROJECT`, `AGENTS_CONFIG_OUTSIDE_PROJECT`, `AGENTS_INSTALL_FAILED` and `AGENTS_FILE_NOT_WRITTEN`.
