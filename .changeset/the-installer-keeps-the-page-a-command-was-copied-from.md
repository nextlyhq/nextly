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
"@nextlyhq/mcp": patch
---

`create-nextly-app --from <label>` accepts the label a copied install command carries, naming the nextlyhq.com page it was copied from, such as `npx create-nextly-app --from quickstart`. Only a label on a fixed list is kept (`home`, `quickstart`, `installation`, `docs`, `blog`, `llms`, `readme`); anything else, an email address or a URL included, is recorded as `other`, and no `--from` as `none`. The label goes only into the anonymous `install_started` usage event. It is never printed, never written into the new project, never saved in a preset, and the command a `--json` result shows leaves `--from` out. `--no-telemetry` and `--dry-run` send nothing, the label included.

The list and the rule are exported from `create-nextly-app` (`PAGE_LABELS`, `pageLabelOf`, and the `PageLabel` and `RecordedPageLabel` types), experimental for now, so a page's copy button can be tested against the labels the installer keeps.
