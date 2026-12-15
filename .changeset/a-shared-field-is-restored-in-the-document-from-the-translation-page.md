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

On a language's translation page, History's restore list shows a shared field disabled, with "Shared field: it changes every language, so it is restored in the document." and a "Restore in the document" link. The link opens the document's editor in a new tab, so the page's unsaved work stays, on the same version, with History open and the restore list showing that field alone chosen, which a screen reader is told ("Only this field is chosen."); it appears only where the person may change the field in the document. A past version's changed shared field on that page says the same and offers the same link, where it said "You can't edit this field". The note "Shared fields are changed in the editor." over a version is gone, and the restore list says its fields go back into the translation page. In the document's editor, a restore from another language's version offers its shared fields; that language's translated fields stay listed, disabled, with "Restored on its language's translation page"; a repeater, group or component whose text is translated inside is held back with them, so restoring never puts another language's text into the editor. The review of a translation whose source changed now shows a "Suggestion" part reading "No suggestion yet" when none is held for the field. A text inside a repeater, a group or a component that is out of date now has the same review ("What changed", then Keep current) as a field of the document's own. The review says where the translation shown came from as its own record says, a held draft's where that is what is shown. The way to the document's restore is offered by the gates that hold whatever the values are; the document's editor reads its own conditions at the hand-off, so a gate whose answer depends on values no longer rests on the page's language. While the translation shown moves under an open review (another editor's save reaching the page), "Keep current" waits for a read that names what is shown, so what is kept is what is on the screen.
