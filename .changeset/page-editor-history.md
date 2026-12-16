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

The page editor has History, in both Page and Details: the clock button beside Publish lists the page's saved versions in the right panel (who, when, draft or published, and its name). Choosing one shows it read-only, its blocks in place of the canvas or its fields in Details, with "Compare with current" (a wide view of what changed, over the editor), "Restore as draft" and "Back to current draft", which returns to the page exactly as it was left, unsaved changes, selection and Undo included. "Restore as draft" asks first, and asks whether to save unsaved changes as a draft or discard them; it then restores the version into the page's draft on the server, keeping the draft it replaces in History as "Before restore", publishing nothing and bringing back none of the version's approvals or schedules.

For plugins, `@nextlyhq/plugin-sdk/admin` adds `useDocumentViewHistory` and `DocumentHistoryPanel` (`@experimental`), with the types `DocumentViewHistory` and `DocumentViewPastVersion`: a document view's History to place in its own layout. `@nextlyhq/builder/shell` adds `useShowInspector`, for a top-bar control that opens something in the right panel. The admin's history panel can be drawn inline where a host places it.
