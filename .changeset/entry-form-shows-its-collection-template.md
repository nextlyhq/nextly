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

On an entry's form, the side panel's Design section now says which collection template draws the entry, "Shown with: Blog post", and under it "Edit template", which opens the template in the page builder previewing that entry, then Preview and View page; giving the entry its own design stays in the section's ⋯ menu. A template not published yet shows the same, marked Draft. A collection with no public address, such as Categories or a form's submissions, is never suggested a template: its entries get no Design section, and the Pages panel's "New collection template" lists only collections with pages, so its "Other collections" group is gone. Such a collection can still be given a template on purpose from the Collection templates list, where its Address is set. Nothing stored changes.
