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

Page builder: a placed component says how many pages use it.

- The component library route now fills each component's `usedOn` from the component usage index, counting every component in bounded reads of the index, and skips the reads while the index is not whole. The inspector of a placed component then says "Used on N pages" (or "Only on this page") instead of always "Not counted yet", and the Add panel's component tiles show the same count.
- Only pages and Singles are counted. A component placed in another component, a pattern or a Layout is placed on no page by that, so those documents are left out. The count does not follow nesting or Layouts; the banner over a component's own view says how many pages a change reaches.
- A count that is only a floor (the index has not reached every page yet, or the read was capped) is left out, so the panel keeps saying it isn't counted yet rather than showing a number that is too small.
- A rich-text box in the panel (a Text's words, a passage) keeps the keys typed while its editor is still loading and hands them to the editor, in order, once it is ready: Backspace takes a typed key back, and Enter starts a new line. If the page refuses to save them when the author leaves the box, they stay in it with the reason, and go to the editor when the author comes back. Before, those keys were lost. Text typed through an input method's composition, or pasted, in that moment is not kept.
