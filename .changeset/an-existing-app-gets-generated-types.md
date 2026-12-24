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

`create-nextly-app .` now ends an existing Next.js app with its types generated, as a new project gets them, in place of the placeholder it wrote before. The app's own `nextly generate:types` runs once the packages are installed. A types file at that path that is the person's own (neither Nextly's placeholder nor the generator's output) is kept, and the CLI names it and says how to generate the types elsewhere. If generation fails, the run says why, names the command to run again, keeps every other change it made, and exits with a failing status, as a new project's run does. When a project's schema has no collections or Singles yet, the closing message says why its types are minimal, and how adding some and running `nextly generate:types` again fills them in.
