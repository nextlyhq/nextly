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

A gap set on a container whose blocks sit one under another (Stack) now spaces those blocks by the gap entered, on the canvas and on the published page, and setting it no longer turns the container into a flex column. In normal flow the page writes the gap as the space above every block after the first, as the default gap already is, so a block's own top margin still overrides it and the Style panel says so beside the gap; laid out as a Row or Grid it is the container's CSS `gap`, as before. A gap from a shared style or a block look spaces the blocks the same way. A gap set together with a Row or Grid stays that layout's gap, so pages saved before keep the layout and spacing they had, and compile to the same stylesheet. The Accordion and the Form, which have no default gap in normal flow, still become a flex column when given a gap as a Stack.
