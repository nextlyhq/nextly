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

The homepage is a page you choose (experimental). Any published page can be set as the site's homepage, from "Set as homepage…" in the builder's Pages panel or the admin's Pages list, or from Site settings' new Homepage menu; each asks first. The site's content route (`createContentPage`/`createPublicContentPage` over `pageBuilderContent()`, in an optional catch-all) serves it at `/` (and `/<locale>` in each other language) inside its header and footer, with everything a page has, and its own address answers with a permanent redirect there; links to it name `/`. The homepage is pinned first in the Pages panel with a house, carries a Homepage badge beside its title in the Pages list, and its Page settings show its address as `/`, then its own address. It can't be deleted ("This is the homepage. Set another homepage first."); unpublishing it asks first and keeps it the homepage. The route's new `home.fallback` (and `home.metadata`) is what `/` shows while there is no homepage. A site that serves `/` from its own code sets `pageBuilder({ siteHomePage: "code" })`. Server code reads and sets it through the plugin's `homePage` service.

The builder now offers only the blocks, placed components and saved sections a blocks field's `blocks.allow` accepts, and a field refusing a placed component says how to accept them: add "nextly/component-instance" to its `blocks.allow` (`core/*` does not include it).

Plugins can say why a built-in action can't run on an entry (experimental): `views[slug].actionHolds` names a route the admin asks once for the entries a list shows and once for a document on screen. A held Delete is drawn disabled with the plugin's reason in the list's row menu, the document's menu and Delete selected, and a plugin can word the question Unpublish asks for an entry. Where the route fails, every action is offered as before. `PluginActionHold`, `PluginActionHoldsAnswer` and `ACTION_HOLDS_IDS_PARAM` are exported from `nextly/config`.

A plugin's list column can be drawn beside each row's title instead of as a column of its own (experimental): a component column with `beside: "title"`, for a mark that belongs to the row's name, such as a badge. And `useEntryFieldsPanel` takes `addressLabel` (experimental), the label a dialog draws the entry's address under where the surface names that address otherwise. In an entry list's row menu, a plugin's row actions now come before Delete, which is last and set apart by a divider.
