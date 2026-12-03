---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

Choice fields in Forms can now show a picture with each choice, offer an "Other" choice with a box for the visitor's own answer, and lay their choices out in columns or side by side. All three are new, experimental settings of a radio list and of a dropdown that takes several choices (drawn as checkboxes), set in the field's settings under its choices.

- **Pictures**: choose Images or Icons. Each choice then gets "+ Add image" (from the media library) or an icon picker on its own row. On a page the choice is drawn as a card with its picture above its label and its radio or checkbox kept in sight. The chosen card's border takes the site's primary colour, and a card with keyboard focus shows a ring. A choice whose image can't be read shows its label alone.
- **"Other" choice**: "+ Add “Other” choice" adds a last choice with a text box beside it, always shown, so it works without JavaScript. What the visitor types is saved as the answer (beside a set's other picks), up to 200 characters, and Other picked with nothing typed is refused with "Please say what your other answer is."
- **Layout**: List, 2 columns, 3 columns or Inline. Columns become one on a form narrower than 640 px, and an inline row wraps with each choice kept whole.

A group offering Other leaves "required" to the server rather than the browser, since words typed in the box with nothing picked are an answer; its label still says it is required. The Form Builder preview draws all three, for a set of checkboxes too, its icons from the admin's own icon set.

Forms saved before these settings draw exactly as before. For plugin and provider authors: the options editor takes an opt-in `pictures` prop, options may carry `image` and `icon`, and a described form field may carry `layout` and `other` (all experimental). A form's choice images are counted as used in the media library, so the form is listed under the image's "Used in" and deleting the image says so first. For that, a `json` field may now declare the media items its value names by id with `mediaReferences` (experimental), which the usage record reads at every save and on `nextly media reindex-usage`. `@nextlyhq/plugin-sdk/admin` has a new experimental export, `loadLucideIcons`: the icon set the admin's icon fields load, for drawing an icon by id with ui's `IconGlyph` from the same chunk.
