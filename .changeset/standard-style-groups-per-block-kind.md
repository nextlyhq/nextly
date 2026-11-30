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
---

Every block's Style tab now shows the standard groups for its kind of block, and settings that make no sense on it are no longer offered up front. A Divider's Border shows no corner radius or outline, and a Spacer's Spacing shows only its margin. A block that holds no other blocks, such as a Button or a Heading, shows its Background as a color and a gradient, with "+ Image" bringing the image's rows in; while an image is set they show on their own. Containers show all of Background as before. Nothing is removed: a setting kept out of view is still found by "Find a setting" and added from "Add CSS property", and a value a page already holds is drawn in its group. The border and outline style menus list Solid, Dashed, Dotted, Double and None first, and the older styles under "More". Plugin blocks get the same rules from their own supports. Nothing stored or published changes.
