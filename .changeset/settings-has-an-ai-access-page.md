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

Settings has an AI access page (`@experimental`): Settings › AI › Access. Someone who holds "Manage AI access" chooses there how far coding agents and AI apps may reach the live site: Off, Read only, Drafts or Full, each with what it lets agents do. An API key made for an agent is shut out at Off; through REST, at the other levels, its own permissions decide what it may do. A choice is saved at once, Full after a question, and every change is recorded in the Activity log and emailed to every owner.

- Everyone with a role on the site can open the page and read the level, so an Editor or an Author now has Settings in the main menu. `GET /api/ai-access` answers them the level and whether AI is turned off (`{ level, turnedOff }`). The stored level, the switch holding it at Off and when it changed are answered to people who manage AI access; someone who may only read settings gets the short answer. An account with no role, an API key and an agent pass are refused.
- The Settings menu's AI group is there with or without an AI package, with Access first and `@nextlyhq/plugin-ai`'s pages after it. While AI is turned off (`NEXTLY_AI=off`, or `ai: "off"` in the config), the group is gone, a plugin's pages in it included, and one line says so.
- A plugin can host pages in the `ai` group as before. `/admin/settings/ai/access` is core's own address: the start refuses a plugin's page there, naming the plugin (`CORE_PAGES_IN_SHARED_GROUPS` from `nextly/config`).
