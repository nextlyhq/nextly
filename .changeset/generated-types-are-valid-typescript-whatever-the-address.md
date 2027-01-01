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

`nextly generate:types` writes valid TypeScript whatever an address holds, and says what it wrote.

- **Type names.** An address with a character no TypeScript name can hold, or one starting with a digit, gave a types file that did not compile. Each now gives a valid name: `2fa-codes` is `_2faCodes`. A name that compiled before is unchanged.
- **Two names that give one type** are refused by `generate:types` and `nextly build` before any file is written, naming both, the type and how to rename one. A collection `post` with drafts and a collection `post-draft` both generate `PostDraft`. A site with such a pair still starts, and a command that writes no types still accepts it: where both hold content, `nextly build --no-types` builds without writing the types. `generate:types` refused such a pair before too, but after it had written the plugin import map. It now leaves the map as it is, and the development server brings an existing one up to date when you open the admin.
- **Two new addresses that differ only by `-` and `_`**, such as `blog-posts` and `blog_posts`, are refused by both commands as `nextly migrate:check` refuses them. An address the newest migration snapshot already records is not judged. A build that writes the Zod schemas and no types judges them only where there is a snapshot; where there is none, it names such a pair and goes on.
- **A configuration the types cannot be generated from**, such as two plugins' field types importing one name from two modules, now leaves every file as it was. `generate:types` used to write the block manifest and the plugin import map first.
- **`-o` naming another types file** now writes the Zod schemas, where they are asked for, to a `zod` folder beside it. Schemas an earlier run wrote under `db.schemasDir` are left as they are: such a run no longer updates them, and names their folder. It no longer writes the block manifest, which Nextly reads only from beside the configured types file, and says so. The plugin import map is still written, beside the configured types file, where the admin imports it from. `nextly generate:manifest -o` with the same path writes the manifest there.
- **The run lists every file it wrote or removed.**
