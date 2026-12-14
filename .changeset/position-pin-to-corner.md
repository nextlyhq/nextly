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

The Style tab's Position choices read Default · Relative · Absolute · Fixed · Sticky, each with a line saying what it does, and z-index is named Overlap order ("Higher numbers sit in front."). Choosing Absolute for a block whose parent isn't positioned makes the parent Relative in the same step, and the panel says "Its parent <name> is now its frame. Undo puts it back."; one Undo takes both back. While a block is Absolute, "Pin to" offers nine points of its frame: a corner or an edge writes that offset 0 and the opposite one auto, and a middle point sets both offsets of its axis 0 and both margins auto, adding Width or Height Fit only where the block has no size of its own, so it is centered in Firefox ESR 115 and Safari 18 too; the four offsets stay editable below and read back as a point only when they hold exactly what it writes, or Custom. The scheme, the parent's positioning and the read-back are read from what is in force, shared styles and wider devices included. In a block style or a shared style, which has no parent of its own, no parent is changed. Nothing new is stored.
