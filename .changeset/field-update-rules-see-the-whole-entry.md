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

Field `create` and `update` rules now receive the whole entry as `data`, as documented: on an update, the entry as stored in the language being written, with the values the save sends laid over it. A rule that reads another field of the entry reads that field's stored value when the save leaves it out, and the value sent when the save includes it. A field whose rule refuses is not written and keeps its stored value, and the rules are asked again on the entry as the save then leaves it, so every field a save writes is allowed on the entry as written. Where a save adds to the entry's pending change or publishes it, its rules read the entry with that change in place. A rule on a field inside a group, a repeater or a field group instance reads its row or instance as the save leaves it. This holds for every way an entry or a Single is written (a REST or Direct API save, a held save, a publish, a bulk or transactional update, a restore of a version, a field rewrite of each copy it changes, and a field group instance saved field by field), and for the checks that ask the rules ahead of a save: a plugin's write check, the translation pipeline's editable texts, a restore's report of what it could not bring back and a release's readiness.
