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

The MCP plugin gains the two route files through which AI apps will find out how to sign in (`@experimental`): `authorizationServerRoute` and `protectedResourceRoute`, from `@nextlyhq/plugin-mcp/next`, for `app/.well-known/oauth-authorization-server/route.ts` and `app/.well-known/oauth-protected-resource/[...path]/route.ts`. No sign-in is served in this version, so both answer 404 and nothing else changes for a site; the MCP docs show the files and what sign-in will need. A site that serves Nextly somewhere other than `/admin/api`, or the endpoint at its own path, passes both `apiRoute` and `path`.
