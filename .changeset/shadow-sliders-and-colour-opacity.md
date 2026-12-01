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

Page builder: shadows are built with sliders in plain words, and a shadow color can have an opacity.

- Each shadow layer is set with "Across", "Down", "Blur" and "Spread", each a slider beside its number and unit menu; "Color", the color picker (a site color or a color of its own, "None" or "Not set"), beside an opacity slider in percent; and "Inside the block" (were "X offset", "Y offset" and "Inside"). The same builder is used for a shadow variable in Design and for a block's shadow in its Style tab. "+ Add layer", moving and removing layers, the light and dark preview and "Edit as CSS" stay.
- A layer color below 100% opacity is stored as `color-mix(in srgb, <color> N%, transparent)`. A site color variable at an opacity still follows that variable's dark value in dark mode. "Edit as CSS" reads that form back into the fields. Shadows at full opacity are written exactly as before.
- blocks-engine: `shadowColourOpacity` and `writeShadowColourOpacity` (`@experimental`) read and write that form; the `ShadowColourOpacity` type names what the reader returns.
- The design-token export now writes such a shadow as a DTCG `shadow` value with the resolved color and its alpha (for a variable, its light value), with the exact CSS, variable and opacity included, kept in Nextly's extension data as before; importing the file brings it back exactly. Before, a shadow at an opacity had no native value.
