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

Nextly now reads the connection strings Vercel Marketplace databases set, and `nextly migrate` connects past the connection pooler.

- **`DATABASE_URL_UNPOOLED`**: set it to the direct connection string of the database `DATABASE_URL` names. `nextly migrate`, `nextly db:sync` and every other `nextly` command connect with it, and so does the app under `next dev`, where the Schema Builder applies its migrations. The deployed app keeps connecting with `DATABASE_URL`, so its traffic still goes through your provider's pooler. Neon's Vercel integration sets both names, so a Neon project needs no setup. Unset, everything uses `DATABASE_URL` as before.
- **`POSTGRES_URL`**: read in place of `DATABASE_URL` when `DATABASE_URL` is unset, on PostgreSQL. Supabase's Vercel integration sets `POSTGRES_URL` and no `DATABASE_URL`, so a Supabase project no longer needs a copied `DATABASE_URL`. Its direct partner, `POSTGRES_URL_NON_POOLING`, is used by the commands as `DATABASE_URL_UNPOOLED` is.

The AI plugin refuses each of these names as a provider's `apiKeyEnv`, as it refuses `DATABASE_URL`: each holds the database password. A direct URL is only read beside the URL it pairs with, so one left by another integration never sends a migration to a different database. With no URL set, the error names both `DATABASE_URL` and `POSTGRES_URL`. See [Pooled and direct connection strings](https://nextlyhq.com/docs/guides/deployment#pooled-and-direct-connection-strings) for what each provider sets, including Prisma Postgres, whose `DATABASE_URL` is its direct connection.
