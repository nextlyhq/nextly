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

Plugins can declare AI tasks (`@experimental`): `defineAITask` in `@nextlyhq/plugin-sdk` and `contributes.aiTasks`. A task says what a model is given, the shape its answer must have, the kind of model it needs, its fixed instructions, the fields it reads and where its result goes (a suggestion, a draft, or back to the caller). It never receives a provider, a key or a network client; the site's AI package does the calling. Each task is known by its plugin's name and its own, so two plugins may each declare `alt-text`. A start is refused before it touches the database, naming the task and its plugin, for a task with no name, one plugin's two tasks of one name, a task with no input or output shape, or one with no known model role. A run is checked against the task's shapes: input that doesn't match is refused before the model is asked, the model is given the parsed input, and an answer that doesn't match ends the run as failed. A plugin turned off or removed takes its tasks with it at the next start. Sites see nothing new until an AI package is added.
