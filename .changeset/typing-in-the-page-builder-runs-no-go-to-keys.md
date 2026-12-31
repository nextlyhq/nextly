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

Typing in the page builder with focus on the canvas, a panel or one of its popups, rather than in a field, no longer runs shortcuts: a word such as "background" held G then R and navigated to Roles, and a phrase such as "Footer raised" opened the Add and Design panels. On those surfaces a shortcut that starts with a plain character waits for a field, while Delete, the arrows, Escape and Ctrl/Command shortcuts such as the command palette keep working; the builder's single-letter panel keys still work from the rail. Any editing surface can declare itself the same way with `EDITING_SHORTCUT_SCOPE` from `@nextlyhq/ui`, and an element with `role="application"` counts as one. Links in the page builder now follow on Enter only, not Space, as links do.
