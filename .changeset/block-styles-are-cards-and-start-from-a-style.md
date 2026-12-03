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
---

The Design panel's block styles are cards, and a new block style starts from the style you pick.

- In the Styles tab, each block style is a card drawn with the style, its name in full (it wraps, never cut), and "★ Default" on the default style of its kind. A folded kind shows its default, such as "★ Primary". The section's line reads "Saved styles for one kind of block. ★ Default is the style a block has until you pick another."
- Pointing at or focusing a card shows how widely it is used ("Used on 6 blocks on 2 pages", "Not used" or "Not counted yet"), and its ⋯ menu starts with the same line. A block's own style says "Every button starts from this style".
- Every menu action stays. An action that doesn't fit a style is grayed with the reason: Duplicate and Hide on the block's own style, Hide on a style you made. "Set as default ★" is now "Set as default", beside its star icon.
- "New button style" (and its kin for each block) opens a small editor beside the panel: a name, then "Start from:", listing every style that kind of block has, each drawn as itself, and "Blank", with the default chosen. A name the kind already has is refused as you type. "Create style" stores the chosen style's values as the new style's own (Blank stores none, so the block's base style shows) and opens it in the style editor.
- The Shared styles' row editors and "Remove unused…" open beside the panel, level with their row, as every other Design editor does.
