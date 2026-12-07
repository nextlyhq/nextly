---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

Every kind of activity and security row now declares its Type (Content, Settings, People and access, Sign-ins and security, Agents and AI access, or Data and system) and a plain-words label, and each row is read as one of eight kinds of actor (Person, Agent, API key, Automation, Plugin, Release, Deployment, System) with its Source and wording. A row keeps only the facts its kind declares: any other is dropped with a warning naming the kind, and the row is still written.

Plugin authors can give each kind in `contributes.audit.kinds` a `type` and a `label` (experimental, additive; new SDK types `PluginAuditKindDeclaration` and `PluginAuditKindType`). A plugin that gives any kind a Type must give every kind one and a label, or the app refuses to start naming the kind; kinds declared the older way keep working and are filed under Data and system by their raw name.
