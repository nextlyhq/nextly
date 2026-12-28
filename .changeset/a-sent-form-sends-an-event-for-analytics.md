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

A form on a page builder page now sends a `nextly:form-sent` event once a send is accepted, so a site can count real sends in its analytics (a Google Tag Manager trigger, for example) rather than button presses. The event is dispatched on the `<form>` element and bubbles to `document`; its detail names the Form block and, for a form picked from the Forms plugin, the form, and never anything the visitor typed. It fires for a send answered in place before the page moves on, and for a plain post once the browser comes back to the form's message, but not on a reload, a move back, or a link opened at that message. Refused, closed and failing sends fire nothing.

`onFormSent` from `@nextlyhq/blocks-react` adds a listener for it and returns the call that removes it, for a React effect. Both are experimental.
