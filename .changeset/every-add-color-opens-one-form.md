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
---

Every "+ Add color" in the page builder's Design panel now opens the same small form: Name, Color, Cancel and Add color. A group's "+ Add color" at the end of its list files the new color in that group, and no longer adds a "New colour" to the site at once. The Colors tab's "+ Add color" at its foot puts the color in no group, listed last under "Colors" with the other colors no group names, and then shows it selected, its own editor open beside its row, so Move to group… is right there. Nothing is added until the form's "Add color", and Cancel, Escape or a click outside add nothing. The form shows the new color's contrast as one badge, "AA ✓" where it is readable as text, with the ratios on hover or keyboard focus, in place of the table that crowded it. A dark value is set afterwards in the color's own editor, which still has Light, Dark and the contrast table.
