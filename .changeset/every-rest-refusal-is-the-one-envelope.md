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

Every refusal the REST request handler answers itself is now the one error envelope, `{ error: { code, message, requestId } }`, sent as `application/problem+json` with the request id in the body as well as the `x-request-id` header. Several answers used to be a bare string or lacked the request id:

- A path no route answers is now **404 `NOT_FOUND`**. It was 400 with the string "Invalid REST route format…".

- A request body that is not JSON is **400 `INVALID_INPUT`**, in the envelope.

- DELETE or PUT on `/api/general-settings` is **405 `METHOD_NOT_ALLOWED`**, with an `Allow: GET, PATCH` header.

- An unknown `/api/auth/...` path keeps its 404 `NOT_FOUND`, and gains the request id and the problem+json content type.

- Saving the admin sidebar groups no longer answers a failure with the raw error message. It answers 400 for a body that is not JSON, 503 `SERVICE_UNAVAILABLE` when the settings service is missing, and a generic 500 `INTERNAL_ERROR` otherwise, with the detail in the server log.

A client that read `error` as a string, matched the text "Invalid REST route format", or branched on a 400 for an unknown path reads `error.code` and `error.message` instead, and expects 404.
