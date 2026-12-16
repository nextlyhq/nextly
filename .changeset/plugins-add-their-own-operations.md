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

Plugins can declare their own operations (@experimental). A plugin declares each with `defineOperation` from `@nextlyhq/plugin-sdk` and lists it in `contributes.operations`: its ID, command words, input and output schemas, risk level, effects, doors, the permission it needs and at least one example, as Nextly's own operations are declared. Its `plan` and `run` stay in the plugin and are called as the person the run acts as, after the same checks as a core operation's: the input against its schema, the door, the person's permission, and the plan. The operation list takes them in after Nextly's own; the `nextly` commands and the command door that serve them from it come in a following release.

- A plugin's commands go under a noun of its own (`nextly seo audit`), or under the noun of a collection or Single it defines, beside the commands Nextly makes for it (`nextly pages export`).
- The list refuses to assemble, naming the plugin, when a plugin's operation claims a command of one word, a noun Nextly keeps for itself, a noun another plugin uses, or a verb Nextly makes for the plugin's own collection (`list`, `get`, `create`, `update`, `delete`, `publish`, `unpublish`).
- An operation needs a permission the plugin declares, its own collections' and Singles' included. One that needs none is refused unless it only reads the plugin's own data and says why.
- An old name a plugin keeps for a renamed command follows the same rule as Nextly's own: kept for at least three of the plugin's releases.
- The operations are read from the plugins' declarations alone, so listing them starts nothing and opens no database. A plugin turned off or removed from the configuration adds none at the next start.
