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

The installer's connection test now says a MySQL login was refused when mysql2 stops it with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, as it does over an unencrypted connection for every wrong password on a MySQL 8 server with the default `caching_sha2_password` login. Before, the person was told only that the installer couldn't connect. The driver can't tell a wrong password from a right one the server hasn't cached yet, so the message gives both readings and names only the server: either the user name or password is wrong, or this is the first login since the server started, which needs TLS (or `allowPublicKeyRetrieval=true` in the connection string, on a network you trust) until the server has cached it. The installer never turns that option on itself.
