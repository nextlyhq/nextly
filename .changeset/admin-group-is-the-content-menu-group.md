---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

A collection's or Single's `admin.group` is now its Content menu group, written as the group's name is shown (`admin: { group: "Blog" }`). The admin's Content panel lists a collection under that heading, with every collection naming the same group (case ignored, shown by the first spelling with a capital letter); Singles are still listed together under Singles. A plugin's collections keep using `admin.group` for the headings inside the plugin's own panel.

`admin.sidebarGroup` is deprecated in favor of `group`. It keeps working: when `group` is not set, its slug is read as the group and shown by the name the site's custom groups give it, as before. A development start says once which collections and Singles in the site's code still set it, and names each one whose `group` and `sidebarGroup` name different groups; there `group` wins. Nothing stored is rewritten.

What to know when updating:

- Collections that already store `admin.group`, whether set in code, created through the API or added by a plugin, now get a heading in the Content panel. Remove `group` to list one under Collections again.
- Where a collection sets both `group` and `sidebarGroup`, its heading moves from the `sidebarGroup` name to the `group` name. The development start's note names only the collections and Singles in the site's code, not rows stored through the API or the Schema Builder.
- A plugin's collection that sets only `sidebarGroup` is now headed in the plugin's own panel by that group's name, where it was listed under "Other".
- A folded group that came from `sidebarGroup` is now remembered by its shown name, so it opens once after the update.
- The collection and Single lists the admin reads answer each item's resolved group as `admin.group`, beside `sidebarGroup` as stored.
