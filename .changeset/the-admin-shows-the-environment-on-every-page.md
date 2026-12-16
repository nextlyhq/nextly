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

Every admin page now shows which environment the site is, for everyone signed in: a blue strip reading "Local" on a local site, an amber strip reading "Staging" on staging, and a calm "Live" label in the top bar on production. A held site's strip turns red and reads "HELD", whatever its environment. Select the strip or the Live label to see where the environment came from, the stamp, whether the site is held and what it does differently. The page builder's editor, which hides the admin's top bar, shows the same Live label in its own bar, right after the back control and before the page's title, and a plugin's full-window view can place it with `EnvironmentBarMark` from `@nextlyhq/plugin-sdk/admin`. The details say what email and webhooks really do, so a staging site with no test inbox says its email is written to the log. System health's Environment fact names the environment the same way. The config's `admin.environment.label` shows beside the environment's name, and its `tone` is no longer read: the colour always comes from the environment.
