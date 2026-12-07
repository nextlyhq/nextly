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
"@nextlyhq/storage-uploadthing": patch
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
"@nextlyhq/mcp": patch
---

The installer says up front that it sends anonymous usage data, and can be told not to. Before its first question it prints one line: "Nextly sends anonymous usage data. Turn it off: --no-telemetry" (with no terminal, on standard error, naming `NEXTLY_TELEMETRY_DISABLED=1` too). Nothing is sent before that line.

`create-nextly-app --no-telemetry` sends nothing at all and saves "off" on the machine, as `nextly telemetry disable` does, so the next `nextly` command stays off too. On the review screen, the row "Usage data: on · change" says what usage data is ("Anonymous: never your name, code, file paths or secrets") and links the docs; "change" turns it off for the rest of the run and saves "off" on the machine. `nextly telemetry enable` turns it back on. `--json` results now say `usageData: "on"` or `"off"`.

What the installer sends is new: that an install started, each section's fixed answer as it is answered (never the project name, a language, a connection string or anything typed), and how the install ended, including failures and cancels, each with a fixed error code. Events are sent as the run goes without holding it up; at the end the installer waits up to 2 seconds in all for them and the closing event, and an address that can't be reached is never mentioned on screen. A random install ID ties an install to its site's first milestones: every new project gets it in its `.env` as `NEXTLY_INSTALL_ID`, on or off, never in a file git tracks, and it is sent only while usage data is on. When a person said no, `.env` gets `NEXTLY_USAGE_DATA_START=off`, which only sets where the first admin's "Share anonymous usage data" switch starts. The installer now sends from Docker, in production mode and with no terminal; it still sends nothing in CI, in a deploy build, in a dry run, or with `DO_NOT_TRACK=1` or `NEXTLY_TELEMETRY_DISABLED=1`, and then writes no machine setting. `NEXTLY_TELEMETRY_DEBUG=1` prints each event instead of sending it.
