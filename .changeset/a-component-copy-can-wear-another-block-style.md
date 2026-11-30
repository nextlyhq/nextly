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

A component copy can wear another block style. In a component's own view, **Let each page change Style** under a block's style tiles makes its block style a property named Style, defaulting to the style it wears; a variant can set it, and a copy picks a variant or a style in its panel (copy, then variant, then the component). Seven category chips can stay Dark while one is Active, all linked to one component. A copy whose style was deleted shows the component's style and says so; a save refuses a newly chosen style its block can't wear and keeps one already stored. Detaching a copy, or deleting its component, keeps the style each copy wore. A component varies a block's look through its block style only, never a color property. A copy of a component with no variants tells anyone who may edit the component "No variants yet · Add one in the component".

For code: `ExposedPropertyType` gains a seventh type, `"style"` (experimental), stored inside the component's JSON as a property pointing at a block (`propPath: "blockStyle"`) with values that are a block style's id or `""` for the block's own look. Code that switches over the property types must handle it. `resolveComponentInstances` takes the site's styles as `namedClasses` (experimental); without them a copy draws the component's style. No migration: components without a style property store and render exactly as before. An older Nextly reading a component that holds a style property refuses to save it (an unknown property type), and draws its copies in the component's style.
