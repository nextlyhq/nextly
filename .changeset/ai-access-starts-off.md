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
---

AI access starts Off on every site (`@experimental`). A site now keeps one AI access setting, Off, Read only, Drafts or Full, which is Off on every new site and on every site upgraded to this release; nothing that reaches a site through it exists yet. `GET /api/ai-access` reads it and `PATCH /api/ai-access` (`{ "from": level, "to": level }`) changes it, for a signed-in person only: an API key, an agent pass, the CLI and the config cannot change it. Changing it asks the new "Manage AI access" permission, which owners hold and no preset role takes, so existing Admin roles do not gain it on upgrade. A preset role's grants are set back to its preset on upgrade, so give Manage AI access to a custom role, not the built-in Admin. A role declared in the config's `roles` or by a plugin may not bundle `manage-ai-access`: the start refuses it, naming the role, and an owner gives the permission in the admin instead. Every change is recorded in the Activity log under "Agents and AI access" and emailed to every owner, saying who changed it, from what, to what and when. `NEXTLY_AI=off` where the site is deployed, or `ai: "off"` in its config, holds AI access at Off whatever is stored, keeps the stored level, and refuses every change, naming the switch. A collection or Single with the slug `ai-access` must be renamed, as the name is now reserved. Exports, imports, backups and site-to-site copies never carry the setting. `nextly/ai-contract` exports the four levels and their names (`AI_ACCESS_LEVELS`, `AI_ACCESS_LEVEL_LABELS` and the `AIAccessLevel` type, all `@experimental`), so a browser bundle names them as core does.
