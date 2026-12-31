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

A block's short texts now have generous limits, counted as people see characters: a Form's Button text and a Button's Label up to 200, a form field's label and each option up to 500, the Form's message after sending up to 1,000, and an Icon's Screen reader label up to 200. From 80% of a limit the field says how many characters are left; past it, what was typed stays in the field, never cut, and the field says it is too long (for example "Button text must be 200 characters or less."). A page's save refuses a text over its limit, naming the block and the field, whether the page comes from the editor, the API, an import or a duplicated block. Button text too long for one line on a small phone shows "Consider a shorter action label. Put extra details beside the button." as advice; the page still saves.

**Compatibility:** a page already holding a text over its new limit keeps it through every save that leaves that text as it is, and meets the limit only when the text itself is changed. `@nextlyhq/blocks-engine`'s `PropSchema` documents `maxLength` (the most characters a `text` or `textarea` prop, or each text of a list, may hold) and `actionLabel` (the text is a button's words), both experimental: a contributed block that declares them gets the same field count, save check and advice.
