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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A list's rows now pair by their own ids alone, on a save, on a change held for publishing, and on its publish:

- A row that only moved is the same row. A held change that adds a row at the front, or swaps two rows, now publishes instead of being refused for fields it never touched.
- A row sent without an id is a new row, whatever it holds. It no longer takes the values of the stored row at its place, so a held change whose rows were sent without ids publishes exactly as its draft shows, whoever publishes it.
- A save that resends a list with every row's id stripped is refused with `ROW_ID_REQUIRED` when the list holds stored rows its writer may not remove: the list would otherwise hold both those rows and the new copies. Send each row's id, from the last read. The same refusal answers a resend naming no stored row whose rows the create rules would otherwise save stripped of values: send the ids, or leave out the fields you can't create. The admin is unaffected: it sends the ids of the rows it holds, and gives each row or field-group instance it adds an id of its own. A restore and a field rewrite are never refused, and neither is a list the rules restore whole.
- A row sent with an id holding a control character or half of a character pair is refused with `ROW_ID_INVALID`, instead of being given another id, unless the list already holds a row under that id. A row saved under such an id earlier keeps it through saves, publishes and restores.
- A field offering several field groups, sent back with its one instance but not the instance's id, is the stored instance on a save and on a publish: written once, with any value its writer may not change kept, never beside a second instance, and never refused for the id.
- Removing a row or an instance whose protected fields hold no value (empty or absent) now publishes. Before, it was refused for those empty fields. A field holding any other value, an empty text among them, is still judged.
- A reorder of a list its publisher may not change at all is still refused.
- Every new instance of a field-group list gets an id when the change is held, under either storage layout.

A list stored before its rows were given ids still pairs by place.
