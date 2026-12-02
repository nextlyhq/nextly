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
"@nextlyhq/mcp": patch
---

A Form block form with a file field can now be sent from a page, with or without JavaScript. Before, the page said "This form needs JavaScript to send a file." and refused every post to such a form, with JavaScript on too. The form now posts its files with its answers as `multipart/form-data`, and names itself in the address it posts to, so the page builder counts the post against the visitor's send limit and reads it only up to what the form's file fields take together; a larger post sends the visitor back to the form, refused, without being read. The Forms plugin judges each file exactly as its upload route does (uploads switched on, the visitor's upload limit, the field's size limit and accepted types, and the media library's check of the file's contents), and deletes every file it stored for a post it then refuses. A post kept as spam for a missing bot-check token stores no file.

For plugin authors, the experimental form provider contract in `@nextlyhq/plugin-sdk/blocks` gains `FormPost.files` (the files sent for the form's `file` fields), and `maxSize` and `maxFiles` on a `file` field's description. `FORM_FILE_NEEDS_SCRIPT` in `@nextlyhq/blocks-react` is deprecated: nothing draws it now.
