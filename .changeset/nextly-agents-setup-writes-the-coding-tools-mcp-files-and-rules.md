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

`nextly agents setup` (experimental) sets up the coding tools in use in a project. For Claude Code, Grok Build (formerly Cursor) and Codex it writes the tool's project MCP file (`.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`) with a `nextly` server that runs `npx --no nextly@<the project's version> mcp`, the project's own installed `nextly mcp`, never a version fetched at run time or one installed globally, and adds `@nextlyhq/plugin-mcp` as a development dependency at exactly the project's version of `nextly`. Where the tool honours a project's own permission rules it writes them too, from the operation list's risk levels: allow rules for the commands that can't change anything, spelled `npx --no nextly …` so they never approve a fetch, and ask rules for the commands that change a live site and for the local server's risky tools (`.claude/settings.json`, Grok Build's read-only allow list in `.cursor/permissions.json`, `.codex/rules/nextly.rules`). Gemini CLI and Antigravity get nothing, and the plan says why. One question shows every file, entry and rule first. Nextly records exactly what it wrote in `.nextly-agents.json`, committed beside the tools' files, and changes only those entries: a rule or server the person wrote is never changed or taken out, a file it can't read safely is left alone with what to add by hand, and nothing is written through a link or outside the project. `--refresh` brings what Nextly set up before up to date, and `nextly upgrade` runs it with the new release after the packages move. Five new codes come with it: `AGENTS_SETUP_NEEDS_APPROVAL`, `AGENTS_TOOL_UNKNOWN`, `AGENTS_NOT_A_PROJECT`, `AGENTS_INSTALL_FAILED` and `AGENTS_FILE_NOT_WRITTEN`.
