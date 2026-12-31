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
"@nextlyhq/plugin-ai": patch
---

The Page Builder comes with two ready-made roles for clients, listed in Security › Roles and given to nobody until an admin assigns them. Content editor (`content-editor`) changes words, images and links on pages, picks the site's block styles and named values, edits entries of the site's collections and publishes. Page builder (`page-builder`) may do all of that, and also add, move and remove blocks, place the site's sections and components, and make and delete pages. Neither may change layout and spacing values, use custom values, edit the design system or edit code. Neither may change sections, components, header & footer sets, templates or the site's Design, settings and code, or delete media. Both are built in: copy one with Copy to change to make a variant. A site that already has a role with either slug or name keeps its own, and the start says so.

A role declared in a plugin's `contributes.roles` can now be `basedOn` a preset role (`@experimental`). It holds what that preset holds on the site, less what `without` takes out (every action on a resource, or only some), plus its `permissionSlugs`. Each development start and `nextly migrate` brings it back to that. Such a role is built in and is never written over a role of the site's own. If its plugin is removed, it becomes an ordinary role holding what it held. A plugin's role names the plugin's own collections by their declared slugs, and a host's rename is followed.
