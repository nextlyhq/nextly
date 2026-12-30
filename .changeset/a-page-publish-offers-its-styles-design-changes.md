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

A page's Publish now names the shared styles the page draws with whose design changes aren't published, with "Publish design changes too" ticked to begin with and leading as "Publish page with design changes", which publishes those changes before the page goes live. Unticked, it says which styles stay as last published before the page goes live alone. An editor who may not publish design changes is told why, with no option. A page that draws with no changed style asks nothing new. A block that wears none of its type's looks counts as drawing with the type's ★ look. Every page counts as drawing with the text styles the site's text follows. A variable made since the site last published that such a style uses is listed beside the style and published with it, since the style can't go live without it. So is the change taking the ★ from a block type's old ★ look, where such a style is that type's ★ look now, since a block type has only one. When the page's styles and the site's other design changes are both asked about, the page publishes once both are answered, with every design change chosen in one publish, and calling off either publishes nothing. "Choose what to publish…" asks the same in its own section, about the blocks of the fields and languages chosen, and publishes the design changes before any component, so a refused one leaves nothing live. The site-wide offer of the other waiting design changes no longer lists what the page's Publish named, so none is asked about twice; where the page's Publish couldn't check its styles, the site-wide offer still offers them.

`@nextlyhq/blocks-engine` exports `starredLookReach` (`@experimental`): which blocks each block type's ★ look reaches, the one selection the style compiler and a reader of a page's styles share.
