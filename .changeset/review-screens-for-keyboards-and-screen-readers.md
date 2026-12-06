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

The review screens work better by keyboard and with a screen reader, and workflows have a guide.

- Each workflow stage is shown as its words with a small shape for its kind, in place of the colour dot: a dashed ring while being written, a half-filled circle in review, a ticked disc once approved, and a triangle with an exclamation mark where changes were asked for, drawn in the stage's colour in the line under the title and the Review section, and in the muted text colour in the Languages panel, so a stage never rests on colour alone.
- Pressing a Publish that waits for approval opens "Ready to publish?", which says what blocks it, where the part stands and since when, and who can approve it, with "Publish without review…" for those who may. It opens under the header on a wide screen, hangs from Publish on a narrower one, and is a sheet on a phone. Focus moves into it and Escape or Close puts focus back on Publish.
- Right after a save the editor reads the review state again, and until that read is back every step and Publish show as busy and send nothing, still focusable. A step pressed then is not retried. Pressed again, it is sent with the parts as they now stand, so it is no longer refused as out of date.
- A step taken, from the header, the Review section or "Ready to publish?", and approving every language at once, are said to screen readers as well as shown in a toast. A refused step is said once, by its alert.
- The comment dialog and "Approve all languages" give focus back to what opened them when they close, or to the editor's main action where a step took that away. In "Choose what to publish…", asking for a reason to publish without review moves focus to the reason, and Back gives it to "Publish without review…" again.
- Assigning a part from the Review section's Assign… menu keeps keyboard focus on Assign… instead of dropping it to the top of the page.
- Refusals in the review screens use the danger text colour, which reads at AA contrast in light and dark.
- The docs gain a Workflows guide: defining and attaching a workflow, the preset, what admins may change, permissions, an edit after approval, publishing without review, releases, languages, agents, the APIs and events, and removed stages. Workflows stay experimental. The Releases page now says a release waits for approval where a workflow is attached, and the Webhooks page lists `workflow.stage_changed`.
