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

The builder's Add panel no longer lists the site's components at the end of Blocks: the Components panel lists them, so each one is shown once. A search in Add that matches components shows one line, "2 components match · Open Components", and the link opens the Components panel on the same search, with the search focused. Add's search now says "Search blocks", and its Sections tab shows how many saved sections the site has ("Sections 3").

The builder's Components panel has the tabs All, Headers, Footers and Other, each with its count, as the admin's Components list does: Headers and Footers list the components used as one, and Other every component used anywhere. A search works within the open tab. Pressing Enter in Add's search when no block matches but components do opens Components too, and a component placed there after Add's Inside / After switch was flipped goes where the switch said.

For hosts of the builder: `SavedComponent` gains an optional `area` ("header" or "footer"), which the Components panel's tabs read; `InsertPanel` takes `onOpenComponents(query, place)`, `place` being where Add's Inside / After switch was flipped to (`{ inside }` or `{ after }` the selected block), and `library.patternsReading`; `ComponentsPanel` takes `initialQuery` and `onInitialQueryTaken`. `InsertPanel` no longer offers component tiles, so a host that placed components from Add places them from `ComponentsPanel`.
