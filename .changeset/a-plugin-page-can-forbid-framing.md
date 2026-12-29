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

A plugin's page can ask that nobody shows it in a frame, neither another site nor a page of the same one (`@experimental`): `forbidsFraming: true` under `contributes.admin.pages`. The page is then served at `/admin/alone/<plugin>/<path>`, and everything under that address is sent `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, whatever `adminFrameAncestors` allows for the admin's other pages. `withNextly()` keeps a `Content-Security-Policy` the site sends there itself and adds the refusal beside it. A config that calls `nextlyUploadHeaders()` sends the same rule; a site whose own rules, host or proxy set either header for that address sends the refusal there too, as the configuration docs show. The headers are part of the build, so a site has them from its next build. The start refuses `forbidsFraming` on a page hosted in Settings, where they are not sent.
