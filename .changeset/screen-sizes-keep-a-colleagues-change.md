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

**If a script of yours saves screen sizes** through the page builder's `site/breakpoints` route, it now has to say which list it started from to remove or change a size. A list sent on its own can only add sizes; one that leaves out or changes a size the site has is refused with a 400 naming it, where it used to be stored as sent. To remove Mobile:

Before:

```json
{
  "breakpoints": {
    "viewport": [{ "id": "tablet", "label": "Tablet", "maxWidth": 1024 }],
    "container": []
  }
}
```

Now, with the list you read from `site/settings` as `base`:

```json
{
  "base": {
    "viewport": [
      { "id": "tablet", "label": "Tablet", "maxWidth": 1024 },
      { "id": "mobile", "label": "Mobile", "maxWidth": 640 }
    ],
    "container": []
  },
  "breakpoints": {
    "viewport": [{ "id": "tablet", "label": "Tablet", "maxWidth": 1024 }],
    "container": []
  }
}
```

An editor left open across the upgrade is refused the same way, and reloading it is enough. `"breakpoints": null`, which goes back to the sizes in your code, works as before.

Saving the site's screen sizes no longer drops a size someone else added. Settings saved the whole list as you had opened it, so a size, a name or a width saved by someone else meanwhile was undone with nothing said, and removing a size could offer to remove theirs too, with every page's styles for it. A save now changes only what you changed and keeps the rest. Where you both changed the same size, or each gave a size the same width or name, nothing is saved, the message names it, and your changes stay on screen. A page's styles are removed only for a size you removed yourself, and only once the list is saved.

One page that can't be saved no longer stops a removed size's styles from being taken off the pages after it, which also kept every screen size from being changed. Its save is tried again where the database only failed for a moment, and once more in the background later. A page that still can't be saved is left as it is, Settings says so, and saving the page once it is mended finishes it.
