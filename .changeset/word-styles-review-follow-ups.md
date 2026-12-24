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

Word styles and Site text, four fixes. A word style on code inside a code block now shows while the code is being edited, not only on the published page. A site's stored word styles or Site text stuffed with unknown parts, or with a very long list of problems, are now refused with a short report, and a long report no longer overflows the call stack when the site's styles are checked. For word styles, the first few unknown parts are named and the rest counted, and the whole list stops at 100 issues with a count of the rest. For Site text, the first few unknown rows, and the first few unknown parts of each row, are named and the rest counted, and the report stops at 50 issues with a count of the rest, though every refused row is still named. The full text editor offers the Word style button only where its editor can set one. While the full editor's word-style list is open, the list is held to a fifth of the screen and the page to the room left, so on a short screen Done and Cancel stay on screen even with a long passage. The page and the list scroll past that.
