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

System alerts ("Background job failed", "Scheduled work isn't running" and "Email isn't sending") now go only to people with the new **Receive system alerts** permission who can also open the screen the alert links to. No preset role has it, so by default only super admins get them.

**When you upgrade:** people with the Admin role stop getting these alerts, in their Inbox and by email, and their open ones leave their Inbox. The dashboard's Needs attention is unchanged. The permission is not given to anyone automatically: to keep someone getting them, give their role **Receive system alerts** in Settings › Roles. Each super admin gets a one-time notice in their Inbox explaining the change. "system-alerts" becomes a reserved name, so a collection or Single with that slug must be renamed.

A new setting, **Settings › Background Jobs › Email system alerts**, on by default, turns these emails off while keeping the alerts in the Inbox. Set `NEXTLY_SYSTEM_ALERT_EMAILS=off` (or `false`, `0`, `no`) where a site is deployed to turn them off whatever the setting says, for a staging site running on a copy of production's database.
