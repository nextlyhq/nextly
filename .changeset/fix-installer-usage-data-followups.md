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

The installer keeps every new project's install ID, waits properly for its usage data, and never loses a key at the review.

Every project the installer creates now gets a random install ID in its `.env` (`NEXTLY_INSTALL_ID`), whether usage data is on or off, debug mode included, and it is sent only while usage data is on. When you said no, `NEXTLY_USAGE_DATA_START=off` is written beside it. The ID still never goes into `.env.example` or a `.env` that git could commit, and the comment above each line says what it is.

Usage data sent while the installer runs is no longer cut off after 1.5 seconds, so a slow first connection still gets through. The installer never waits for these sends; at the end it waits at most 2 seconds in all for them and its closing event, then gives up on anything unanswered, so the process still exits on time.

Keys pressed as one question closes now reach the next one. Enter or Ctrl+C typed while the last answer was being taken could be lost, leaving the review waiting. Ctrl+C typed while the setup is busy, such as during a connection test, still stops the run.
