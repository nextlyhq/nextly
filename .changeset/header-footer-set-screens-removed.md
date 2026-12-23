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

The header & footer set screens and their routes are removed (experimental). Headers and footers are unaffected: every page draws exactly what it drew, and the carry-over of sets to each page's own header and footer still runs at the start and on the jobs runner on any site that hasn't finished it.

- Gone: a set's view in the builder, **Make site default** and **Import from file** above the Header & footer list, **Remove header & footer…** in a set's form, a set's Header and Footer pickers, and the starter's **Use a component** on a header or footer still drawn from a set. On a set's form its areas show as plain rows. A file exported from a set imports through **Import from file** above the Components list, as components.
- Gone, answering "not found": the routes `/layouts/:id/make-default`, `/layouts/:id/remove`, `/layouts/counts`, `/layouts/new`, `/layouts/:id/title`, `/layouts/:id/duplicate`, `/layouts/:id/areas/:area`, `/layouts/areas/:area/component`, `/default-layout/areas/:area` and `/layouts/area-choices`. `/layouts/area-components`, which a page's Header and Footer rows read, stays, without its `mayChoose`. The site settings read (`/site/settings`) no longer returns `mayChooseDefaultLayout`, `defaultLayout` or `layouts`: choose the site's default header and footer with `/site/parts`.
- A plain delete or unpublish of a set, or of the site's default set, is refused saying the set is removed once every page has its own header and footer.
- Where a form is used, a header & footer set that places it now links to the set's form.
- In the admin, a field whose `admin.component` names a component the admin doesn't register (a site's stored field can still name one a plugin no longer has) now draws the built-in field for its type instead of nothing, as an unregistered List view already draws the default list. The development warning naming the path still shows. A `json` field and a plugin's own field type get no such stand-in.

Nothing is dropped. The `layouts` collection, a page's `layout` and `noHeaderFooter` fields and the settings' `defaultLayout` and `seededLayout` stay declared as storage, so `nextly migrate:create` writes no drop of their table or columns on any site. They are dropped in a later release, once Nextly can hold that drop back on each site until its carry-over has finished.
