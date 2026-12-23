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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

A `false` entry in a read's `select` now leaves that field out, on the Direct API, REST and the operations alike, as the docs always said. A selection of `false` entries alone returns every field the caller may read except those.

**This changes what existing Direct API code gets back.** `find`, `findByID` and `findSingle` used to ignore `false`: `select: { body: false }` returned `body`, and a selection of `false` entries alone returned the whole document. They now leave those fields out. If your code passes `false` and uses the field it names, remove that entry. `select: { title: true, body: false }` still returns `title` alone, and `select: {}` still returns the whole document. The id and the system timestamps stay in every answer. A `false` entry naming no field of the collection or Single (a typo, a renamed field) is now refused with a validation error on every door, so it can't return the field it meant to leave out.

REST's `?select=` now means the same: `{"body":false}` used to be refused with a 400 and now returns every field except `body`. A Single's REST read now honours `?select=`, which it used to ignore. A read that selects some fields of a field group, or leaves other fields out, now populates that field group as a whole read does. The upgrade guide and the Direct API reference describe the rule.
