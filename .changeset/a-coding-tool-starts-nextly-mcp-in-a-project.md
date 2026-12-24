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

A coding tool can now start `nextly mcp` in a project to reach Nextly over the Model Context Protocol on standard input and output. Core's command is only a loader: it loads the new `./stdio` export of `@nextlyhq/plugin-mcp` from the project, at exactly the version of `nextly`, and never fetches a package. It refuses at once while AI is turned off (`NEXTLY_AI=off` or `ai: "off"` in the config), and with the package missing or at another version it names the install of the matching version on one line of standard error; run by a person at a terminal, it offers to run that install first. On a database on this machine the server acts as the project's local owner, the person `nextly whoami` names: each call goes through the command line's run path under that person's permissions, and each write is recorded in the Activity log as an agent's action for them. The person is checked again on every call, so one deactivated or deleted while the coding tool is connected is refused from then on, and the site starts as the database stores it, with no schema sync or migration of its own. A database elsewhere is refused, naming `--site`; `nextly mcp --site <name>` serves through a saved site's command door with an agent pass, under the site's live rules. Before any administrator exists it serves only `get_initial_context` and says how to create the first one. Standard output carries protocol messages only.

The MCP adapter now serves only the operations its curated tool list names and passes over every other operation marked for agents, so an operation core adds for its command line no longer stops a door from starting. A server failure it answers is now logged by its code, its reason, the tool and the request ID only, never its log message, the rest of its log context or its cause, on the site's MCP endpoint as on the stdio server, whose log a coding tool keeps in its own files. The curated list names no core operation yet, so the local server lists no tools in this release. `@nextlyhq/plugin-sdk` is now an optional peer dependency of `@nextlyhq/plugin-mcp`: the site's MCP endpoint still needs it, and the install docs add it beside the plugin; a project that installs the package only for `nextly mcp` doesn't need it.
