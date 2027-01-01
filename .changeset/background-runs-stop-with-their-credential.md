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

A background run stops once whoever started it no longer may run it. The run keeps the credential it was started with, by its kind and id and never its token: an admin session, a command-line sign-in, an agent pass or an API key. AI jobs over many entries are held so too. No run starts with an AI app's pass, since AI apps only look and read. Each pass of the site's jobs runner asks again whether that credential, its person and the permission the run needs still stand, and otherwise the run fails with no step taken, saying so in `nextly jobs get`, with the reason in the Activity log. A check that can't be made takes no step and is tried again a minute later, and so is a run met before `nextly migrate` has run. A long operation approved after the sign-in or pass that asked for it ended isn't started, and its request says to ask again with a new one. A run a person started under an earlier version, which kept no credential, stops and says to start it again; a run nobody started goes on as before. A plugin's run is started for somebody only with the caller its route's `ctx.caller.identity()` answered. A long operation that agents can reach must name one stored permission and run on the site's door, or Nextly refuses the site's operation list. This adds the column `started_with` to `nextly_data_runs`: run `nextly migrate` when you upgrade.
