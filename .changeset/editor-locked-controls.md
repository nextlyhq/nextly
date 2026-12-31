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

The page editor now holds what a person's role doesn't let them change, instead of letting the save refuse it. A held control stays in place, disabled, with a line saying why and who to ask ("Your role can change words and images. Ask your designer to change the layout."). Without "Change words, images and links", a block's Content tab settings, its own Advanced settings and Never quote are held; without "Change layout and spacing", Hide on; without "Edit code", the block's HTML id, classes and attributes, and custom CSS and page code don't show; without "Edit the design system", the Design panel is read-only with the reason. A Style section is held only where the role may set none of it: picking one of the site's named values is changing words. A block that brings its own inspector is held the same way, only where the role may change none of the settings the block declares, and a held text passage takes no typing. Any edit of a kind the role may not make, by any control, key, paste or drag, is refused before it reaches the page, with the reason, by the same reading of a change the server judges a save by.

New in `@nextlyhq/builder/shell` (@experimental): the shell's `allowedEdits` prop, the kinds of change the person may make; `EditorAllowedEdits`, `editAllowed`, `heldForRole`, `refusedForRole`, `useAllowedEdits`, `useHeldForRole`, `HeldForRole`, `HELD_KINDS`, `ROLE_RIGHT_WORDS` and `DESIGN_SYSTEM_RIGHT_WORDS`.
