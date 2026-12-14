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

`@nextlyhq/adapter-mysql` and `create-nextly-app` now require `mysql2` 3.26.5 or later. Earlier 3.x releases carry ten advisories, among them a critical SQL injection on non-UTF-8 connection charsets (GHSA-jxvc-9hcf-fw42). mysql2 3.26 no longer fetches a MySQL 8 server's RSA key over a connection without TLS, so a login that fails with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` needs TLS (the adapter's `ssl` option) or, on a network you trust, `allowPublicKeyRetrieval=true` in the connection URL. A plugin scaffolded with `create-nextly-app --template plugin` now asks for Vite 7.3.8 or later, past a remote code execution through the Vite dev server (GHSA-p4f5-76q4-ffq7).
