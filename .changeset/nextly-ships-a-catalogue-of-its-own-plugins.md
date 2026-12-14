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
---

Nextly now has a catalogue of its own plugins (experimental): SEO, Forms, Page Builder and MCP, each with a short name (`seo`, `forms`, `page-builder`, `mcp`), and the rules that say who stands behind any plugin. A short name, with or without a version, is looked up only in that catalogue, never on npm, so a package someone published under the same word cannot stand in for one of Nextly's plugins. A short name that isn't in the catalogue installs nothing; when it is close to one that is, the message names it (`Did you mean "seo"?`) with the command that adds it. A name that is neither a name to look up nor a folder, git or web address, such as an `npm:` alias, is refused rather than passed on. A plugin's declaration can now give the name people see for it (`displayName`, experimental), and the catalogue shows each plugin by that name, or by its package name when it gives none. The MCP plugin's package description no longer calls it experimental. Every plugin has a tier read from its package name alone: "Official" for `@nextlyhq/plugin-*`, "Labs · Experimental" for `@nextly-labs/*`, and "Community · not reviewed by Nextly" for any other package, each with a sentence saying what it promises. A community package named like one of Nextly's plugins, or published under a scope near Nextly's, is called out with what it resembles. The catalogue arrives ahead of the commands that read it: `nextly plugins add`, `list`, `info` and `search`, and the admin's Plugins screen, use it as they adopt it. Until then, `nextly plugins add` takes a package name as before.
