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

The Menu block's look for a link the page sits under (such as Blog while a post is read) has a Weight row, like the current page's link, written as `--nx-pb-menu-area-weight`; left unset, the link keeps the weight it inherits, so existing menus look the same. The two looks are now called "Current page" and "Current section" in the Style tab, and their tooltips say which link each one styles. Their stored keys and CSS variables are unchanged.

The History panel groups its entries under "Today", "Yesterday" and each date in the admin's display time zone, the same zone its times and the pinned "Currently published" row are written in, so an evening entry is no longer listed under the next day when the browser runs in another zone. A time stored without a zone is read as UTC for both its day and its time.
