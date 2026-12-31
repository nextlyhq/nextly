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
"@nextlyhq/storage-vercel-blob": patch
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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A site's fonts can come from one stylesheet instead of being repeated in every page. Give a pages route `pageBuilderFonts()` (`@experimental`, from `@nextlyhq/plugin-page-builder`). Its published pages, and coded pages framed with `createSiteFrame`, then link `/_site/fonts.<name>.css`. That address names the stylesheet's bytes, so it is cached as immutable, and a font change makes a new address. A page cached from before the change is sent on to the current stylesheet, so its fonts never drop. Pages that show drafts keep their fonts inline. The route file the page builder scaffolds turns it on; existing sites are unchanged until they add it.

`withNextly` now forwards `/_site/` to Nextly's API handler, after the site's own files and rewrites, so a plugin can serve files there. The renderer takes `fontsStylesheet`, the page route takes `fontsStylesheet` (both `@experimental`), and `@nextlyhq/blocks-react/next` exports `siteFontsSheet`.
