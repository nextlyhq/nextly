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

Every operation in Nextly's operation list now has one way to run, whichever door asks for it: its input is checked against its schema, then the door, then the acting person's permission, then a plan is made (what would change, what it would set off, the run's level, an ID and a fingerprint), the plan's level goes to the approval rules, and only then does the operation's own code run. A dry run is judged by the approval rules like any run and, where they would let it go ahead or hold it for approval, returns the plan and changes nothing; a refusal never carries the plan. A run bound to a plan changes nothing once its target, or what it would set off, has changed since. Access checks are never off, except for Nextly's own fixed set of schema upkeep operations on your own machine or in a deploy, and of operations that only touch project files; a plugin's operation can't claim either. Nothing reaches this path from the `nextly` command yet; the commands built from the list will. Five new CLI error codes name its refusals, each ending with exit code 2: `OPERATION_DOOR_REFUSED`, `OPERATION_NEEDS_PERSON`, `OPERATION_NOT_TRUSTED`, `APPROVALS_NOT_AVAILABLE` and `OPERATION_PLAN_CHANGED`.
