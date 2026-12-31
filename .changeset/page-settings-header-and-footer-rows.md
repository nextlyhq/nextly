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

The page builder's Page settings now show two rows, Header and Footer, in place of the single "Header & footer" menu. Each row reads "Site default" until changed and lists the site's other headers (or footers), each with a picture, and None. Selecting the header or footer on the canvas offers "Use another header on this page" (or footer) beside Edit, which sets the same row. The canvas draws each part the page chooses at once, and another page keeps following the site. A page that still uses a header & footer layout keeps what it shows: its first change in a row moves it to its own choices, keeping the other part as it was. On a site that draws its header and footer in code, neither row is shown. The entry page's Page Builder card shows the same two rows. "Use a different header on this page", which copied the site header into a new layout for one page, is no longer offered; choose a header in the Header row instead.
