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
"@nextlyhq/plugin-ai": patch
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

`ai({ provider: "openai" })` names one provider by its kind alone, short for `ai({ providers: [{ kind: "openai" }] })`, and `nextly plugins add @nextlyhq/plugin-ai --option provider=openai` writes it; `nextly ai setup --provider openai` passes the same option to the add. It takes `openai`, `anthropic`, `google`, `mistral` and `gateway`; a kind that needs an address or a name (Azure, Bedrock, an OpenAI-compatible service) is refused with the `providers` line to write instead, and `provider` given beside `providers` is refused. `nextly plugins add @nextlyhq/plugin-ai` with no option writes `ai()`, as before.
