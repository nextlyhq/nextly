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

Every command run on a saved site now names that site's environment on its target line, `● STAGING staging.example.com · as Sara Malik`, with `HELD` after it while the site is held: local in blue, staging in amber, production in red, and the same words with colour off. A command run on this machine names the environment its database is stamped with once it connects. A site on an older Nextly still works, and its line names no environment.

- **`--json`:** every command's document carries `environment` and `held`, each `null` where the run can't know it. On this machine, `held` is `null` where it would depend on `next dev` or `next start`.
- **The command door (@experimental):** `GET /command/caller` also answers the site's `environment`, `held` and `schemaVersion`, only to a signed-in caller; the discovery document is unchanged. `nextly migrate:status` reports the same schema version (`schemaVersion` under `--json`).
- **Saved sites (@experimental):** `nextly sites add <name> <url> --env <environment>` saves the environment you expect a site to be in. The site's own answer always wins: a run on a site that says otherwise prints both and how to update the saved entry. A second site saved as `production` is refused with the new `SITE_PRODUCTION_TAKEN`, naming the first. `nextly sites list` shows each site's saved environment.
- **`nextly.sites.json`:** a site's entry may carry `env`. The command line now keeps every key it does not know when it writes the file, so an older and a newer version no longer drop each other's fields. An older command line reads a file with `env` but drops the key on its next `sites add` or `sites remove`.
