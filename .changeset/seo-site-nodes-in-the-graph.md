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
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

A site can now add its own JSON-LD nodes to the SEO plugin's graph with `structuredData.nodes`, such as a product and its offer read from a catalogue Nextly does not hold. The function is asked for each page with the page's address, its entry and the `@id`s of the plugin's own nodes (the page, the website and the organisation or person who runs the site), and the nodes it answers are served in the page's one JSON-LD script, linked to the plugin's by `@id`. The plugin's own nodes always win: a node that describes an `@id` the graph already describes, or one JSON cannot state, is left out and logged, and a function that throws leaves the page's graph as it was. Every value is escaped as the plugin's own are, so a value holding `</script>` or a line separator stays text.
