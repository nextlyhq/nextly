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

A field that offers several field groups and holds one (`components` without `repeatable`) keeps its content. Its text could be emptied, with the save or publish reported as successful: by publishing one language or the shared fields on their own, by restoring a version, by duplicating an entry, and by a script that sent back what it had read. Inside another field group, the editor showed such a field as empty and emptied it with every save. It now shows its content and keeps it, also when a version is restored into the editor. One language's editor no longer shows the group empty while another language has unpublished changes.

Where one of its fields has an `update` rule, somebody the rule refuses can change the other fields by sending back what they read, and can publish a waiting change in which nobody edited the guarded value. Before, the first was dropped without a word and the second was refused. Their unpublished change also left the guarded value out, so that somebody else's publish emptied it. A change that waited like this before the update is shown and published with the value as it is live. That holds for the fields directly in the field group. A change held before the update can still lack a guarded value inside a group or repeater of that field group, or of one placed in a repeater row, and publishing it empties that value. On a site with one language, discard the change and make the edit again. With several languages a discard doesn't bring them back, since every language shares them: somebody who may change the field enters the value again before the change is published.

Saving such a field unchanged records no new version, and its translations are recorded and shown as out of date like any other, also when a script sends the list a read gives.

A save now refuses, with the field's name, a list of more than one for such a field and a value that names no field group the field offers. Before, it emptied the field.

If you restored an earlier version and hadn't published it before the update, restore it again: publishing such a change is refused with a message that says so.

A discard of the last language waiting clears that restored text, as far as the field rules let the person who discards. A field rule that reads a translated field of the document isn't given that field there, so it may let somebody it refuses clear the text. The text stays in the document's history.
