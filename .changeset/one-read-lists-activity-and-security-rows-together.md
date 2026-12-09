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

A new read lists the activity and security records together, newest first: `GET /api/activity-log` (experimental), for people holding "View activity log". It pages by an opaque cursor that stays correct while rows arrive, with no fixed limit on how far it goes, and filters in the database by Type, Source, date range, who (a person with the agents acting for them, or an API key), target, action and the agent filter (agent, agents only, a person's agents, door, session). `type` and `source` take one value or a comma-separated list, and a value it does not know is ignored. Every row is checked against what the reader may see, IP addresses and browsers reach owners only, and `meta.incomplete` says when rows were left out because a check could not be answered. `GET /api/activity-log/filters` answers the filter choices the reader has, and `GET /api/activity-log/:record/:id` one row. While AI is turned off for the site, the agent filter is refused with a plain error and past agent rows stay listed. An agent's read is filed under Agents and AI access. A plugin's rows about a document are found by the target filter when its kinds declare the facts that name one. A plugin-defined person is named by their kind, never their id, and reads "Deleted user" only once erased.

Plugins can add filters to the log through `contributes.audit.filters` (experimental, additive; new SDK types `PluginAuditFilterDeclaration` and `PluginAuditFilterColumn`): each matches one of the agent's name, the credential, the door or the agent session, and a filter on any other column refuses to start.

`nextly migrate` adds eight indexes to `activity_log` and `audit_log` for the log's filters. On a large log, PostgreSQL holds writes to each table while its indexes build (measured: about 1.5 to 2 seconds per million rows, depending on the hardware); MySQL builds them while writes continue.
