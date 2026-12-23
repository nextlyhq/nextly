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

Outbound requests that must reach only the public internet (webhook deliveries, email attachments fetched by URL, and other server-side fetches through the same check) now refuse every IPv6 form of an internal address. Before, the check missed the NAT64 prefixes (`64:ff9b::/96` carrying a private or loopback IPv4, and `64:ff9b:1::/48`), 6to4 (`2002::/16` carrying one), site-local `fec0::/10` and the IPv4-compatible `::a.b.c.d` form, so a URL or a DNS answer in one of them was taken as public. IPv6 addresses are now judged by the same rules as plugins' outbound requests.
