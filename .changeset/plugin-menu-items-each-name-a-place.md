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
"@nextlyhq/plugin-ai": patch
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

A plugin places each of its admin menu items where it chooses, or nowhere,
and names its main and settings pages.

- Each menu item names its own place with `section`: the main menu
  (`"standalone"`), `"collections"`, `"singles"`, `"users"`, `"settings"`, or
  `"none"`. An item that names none takes the plugin's `admin.placement`.
- There is no Plugins place any more. An item that names `plugins`, or names
  no place while its plugin names none either, gets no menu link. Its page
  still opens by its address, from links inside the plugin's own pages and,
  as the main page, from the plugin's Open. A development start warns about
  it: "Plugin <name>'s page <page> has no place in the menu. It opens only
  from Installed. Name a place in its admin menu to show it." The admin
  never shows that text. To keep such an item in a menu, name a place for it
  or for the plugin.
- The same goes for a plugin's collections, which are listed in the plugin's
  place: a plugin with collections that names no place (or names `plugins`)
  no longer has them listed in any menu, and a development start warns about
  each one. Name a place for the plugin, such as `"collections"`, to keep
  them listed. An item whose own `section`, or a site's override for it,
  names a place there is not (`plugins`, `media`, `dashboard`) gets no menu
  link and is warned about too.
- An item placed in the main menu gets the plugin its own item there even when
  the rest of the plugin is placed elsewhere.
- `admin.landing` is the plugin's main page, wherever its items are placed.
  The new `admin.settingsPage` marks its settings page, which must be one of
  its own pages (anything else is ignored, with a development warning).
- A site's `admin.pluginOverrides` keeps working, and gains `items` to move
  one item, keyed by its `to`. An override naming `plugins` draws no menu
  link. There is still no admin screen for moving or hiding plugin items.
- A place never grants access: each page's own permission decides who sees
  it. A menu item linking to one of the plugin's pages is listed only for a
  reader that page lets in, even when the item asks no permission of its own.
  A plugin's own item in the main menu shows to whoever it opens something
  for (its main page, a collection its panel lists, or an item of its panel),
  not only to people who can view Settings, and no longer shows where it
  would open an empty panel. The Settings, Collections and Singles entries
  show for someone whose only way into them is a plugin item placed there.
  The command palette still lists every plugin item the reader may open,
  including those placed nowhere.
- A plugin made by `create-nextly-app`'s plugin start names its place: its
  own item in the main menu.
- Breaking, for code that names them: `AdminPlacement.PLUGINS` is removed and
  `AdminPlacement.NONE` added, and an item's or page's `section` no longer
  takes `"plugins"`, `"media"` or `"dashboard"`. The Media and Builders panels
  no longer list plugin items, and the Plugins panel lists only its own links
  (Installed, the plugin settings links and Browse).
- Nextly's own plugins: SEO, Forms and Page Builder stay in the main menu,
  Accounts moves under Users, Commerce's catalogue is listed under
  Collections, and SEO's Settings page is its settings page.
