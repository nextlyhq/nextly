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

Unpublishing an entry or a Single takes it offline and leaves the changes that were waiting on it whole, in every language. The editor shows them, later saves are added to them, and the next publish puts them live, the text of rows they added included.

- Where no workflow is attached, a waiting change never stops a page from going offline, whatever it holds and whichever language it waits in. That holds for the editor, the API, bulk actions, releases and `locale: "*"`.
- Publishing a whole page with a release, or with `locale: "*"`, while a change waits in another language is refused. That is also so after the language was unpublished: publish or discard its change first. The release's check names the language (`detail.locales`). A request for every language answers "The resource has changed since you last loaded it. Please refresh and try again."
- **Discard draft** on a page that isn't published says that the page goes back to what was saved without the change.
- For code: a save to such a page goes into the waiting change, so a read needs `draft: true` to see it. A publish made inside a transaction, or with the server's `updateEntries`, leaves the change waiting and puts the last live values live. Publish with `nextly.update` to include it.
- Where a workflow is attached, unpublishing an entry saves its waiting change into the entry, and a waiting change can still stop an entry or a Single from going offline.
