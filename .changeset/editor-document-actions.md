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

The page editor offers every action the entry form has, in both of its views. Its ⋯ menu holds Duplicate, Copy ID, View API response, Pin to dashboard, Discard changes, Discard draft (on a published page with a draft over it) and "Delete page…". "Delete page…" asks first and then opens the Pages list. Each action keeps the form's permissions, holds and questions. Preview's arrow holds "Share preview link…", which opens the form's own share popover. Where a review workflow holds publishing, the workflow's next step ("Submit for review", "Approve") takes Publish's place, with "Request changes…" on its arrow. The stage the page is in shows beside Save. A Publish the workflow holds opens "Ready to publish?". The page checks now say how many checks hold back publishing and how many are suggestions. A field that Publish would refuse is listed first, and choosing it opens Details at that field. Choosing a block's check brings the page back into view.

Duplicate now appears in every collection form's ⋯ menu for people who may create entries in that collection. It copies the entry as a draft through the server's own duplicate, which clears the slug and marks the title as a copy, then opens the copy.

New in `@nextlyhq/plugin-sdk/admin` (@experimental): `useDocumentMenuActions()`, the form's ⋯ rows for a view that draws Save and Publish itself; `useDocumentPublishHolds()`, the fields the editor's own publish rules would refuse now; and `DocumentSharePreview` with `useCanSharePreview()`, the form's share popover for a view's own control.
