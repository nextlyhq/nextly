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
"@nextlyhq/mcp": patch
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

`create-nextly-app` gains the question flow its guided setup will ask through; it is not used by the installer yet. Questions come in four sections (Project, Hosting and data, Features, Coding tools), each with a line above it naming its section and place, such as "FEATURES · 3/4". Every question starts on its default, so Enter takes it. Esc goes back with the answer kept, Tab skips to the review with the defaults kept for the rest, and both are named under each question. Each answered question stays on screen as one line, and cancelling with Ctrl+C writes nothing and exits with code 130. In this flow Esc is Back, never cancel; on the first question it does nothing. `@clack/core` becomes a direct dependency, at the version `@clack/prompts` already pins.
