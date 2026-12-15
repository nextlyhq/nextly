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

The Page Builder declares six permissions a role can hold, each listed with a one-line description under Page Builder › Page editor in the role editor: Change words, images and links (`edit-page-builder-content`), Build with approved sections and components (`edit-page-builder-structure`), Change layout and spacing (`edit-page-builder-layout`), Use custom values (`use-page-builder-custom-values`), Edit the design system (`edit-page-builder-design-system`) and Edit code (`edit-page-builder-code`). The server checks each one on every write of a page, through the editor, the REST API or the Direct API: a change sent without the permission it needs is refused, naming it, and nothing is stored. Each one only narrows what a role could already do: editing the design also needs Site style: Can edit, and custom CSS and page code also need Manage page builder site settings. Publishing stays each collection's Can publish level.

On upgrade, every existing role that may create or update a collection with a Page Builder field gets all six, once, so nobody can do less or more than before; Admin, Editor and Author hold them as presets. In the role editor, setting such a collection to Can edit turns the six on for the admin to turn off. A role made through the API or in code holds exactly the permissions it is given: add the six slugs to one that should edit pages built with the Page Builder.

A plugin permission can now name the roles it is granted to when it first appears, `grantOnCreationToHoldersOf` (`@experimental`), with the new `PermissionHolding` type exported from `nextly` and `@nextlyhq/plugin-sdk`: a permission by name, or an action on every collection and Single with a field of a type. The permissions list (`GET /permissions`) says, for such a permission, which permissions turn it on in the role editor (`turnsOnWith`). `@nextlyhq/blocks-engine` exports `pageEditKinds`, `PAGE_EDIT_KINDS` and the `PageEditKind` and `PageEditKindsOptions` types (`@experimental`): what kinds of change a write makes to a stored page.

Security fix: every write core judges now names who makes it to a field type's validator (`PluginFieldWrite.caller`), including a draft promoted when a Single is published and a field rewrite of a Single, which named no caller before. A field type that only lets some callers change a value, such as the Page Builder's page code and custom CSS, could not judge those writes by their caller; a write that names no caller is now judged as one nobody signed in makes, never as trusted code. A write by nobody signed in is asked by the Public role's grants (`caller.can`), read where the collection and Single gates read them, so a site that lets visitors write a page judges them by the Page editor permissions it gave Public. Core can no longer validate a value without saying whose write it is: a validation no entry write is behind (a schema's default fill, a stored value judged again, `validateFieldValues`) says so, and a plugin field type's validator is told it (`PluginFieldValidateArgs.notAnEntryWrite`, `@experimental`). A validation naming neither is refused by the Page Builder's checks.

Known limit: dropping a whole repeater row, or clearing a group, that holds a Page Builder field isn't judged yet, so a person can remove a block kind they couldn't edit that way. Layers locks are affected the same way. A follow-up change fixes it.
