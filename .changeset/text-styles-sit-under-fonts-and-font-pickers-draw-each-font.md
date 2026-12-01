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

Design's Text tab reads top to bottom: Fonts, then Text styles, then Default text with "How text works" on its header, then "Screen sizes for fluid text", the type scale, and the font and weight values. Fonts, Text styles, Default text and the screen sizes fold like the tab's other groups; on a first visit only Fonts is open, and a folded section shows what it holds ("3 styles", "360 → 1280px").

Every font picker in Design opens on a search and lists "Your site's own font", "On this site" and "System", ending with "Manage fonts…". The Body and Headings fonts are named with the font each is ("Body font (Inter)"), and every font's name is drawn in that font, loaded from the site's own files only as its row scrolls into view. A weight menu lists the font's own weights first and the others under "Not in this font", each marked "Browsers fake this weight". A Default text row's typed size and a text style's sizes read Fixed or Fluid, as every size editor does, and never show a fluid size's code.
