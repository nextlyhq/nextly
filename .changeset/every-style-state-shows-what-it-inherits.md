---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

In the builder, a style field left empty shows the value it inherits, grayed, with a short tag saying where it comes from, in every state and in a block style's editor as on a placed block. Design › Styles › Button › Primary now shows, in Normal, the block's defaults ("Block defaults"), and in Hover, Focus, Pressed and Disabled, what the style sets in Normal ("Normal") and the defaults under it. The style editor reads this from the page's own compile of one block carrying the style's values, so a field never claims a value the page doesn't draw. An inherited colour is named by its variable in the field ("Primary"), with its swatch painted, and its code name joins the field's line only while "Show CSS names" is on. Tags name the tier a value comes from ("Block defaults", "Primary style", "Normal" for the same block or style in its Normal state), with the whole source in the tag's tooltip. `InspectorPanel`'s `lookEditing` takes an optional `trace`: the host's page compile, asked of another document (experimental).
