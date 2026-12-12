---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

The Blog template is removed from `create-nextly-app`. Every start (Blank and Plugin) now comes
with the installer, so making a project needs the network only to install its packages; nothing
is downloaded from GitHub any more.

- `--template blog` (or `-t blog`) stops before anything is written, says the Blog template was
  removed, points to the "Build your front end in code" guide and to `--start website`, and exits
  with 2, the code for a refused run (`removed-choice` in the `--json` document). A direct
  `createNextly({ projectType: "blog" })` call is refused the same way.
- `--branch` changes nothing now and says so: no start is downloaded. It no longer makes the
  project's Nextly packages follow the newest alpha either. `--approach` says it changes nothing
  for every start. Both still parse for a few releases.
- `--use-yalc` without `--local-template` copies the bundled templates instead of downloading.
- The start question offers Blank and Plugin only; the dimmed "More templates coming soon" entry,
  which made a Blank project when picked, is gone, as is the schema approach question.
- The Blog's docs page is removed; the Templates page and the quick start point to the guide.
- A project made from the Blog template before this release keeps working: its code and its own
  sample-content route are its own, and nothing in Nextly removes or needs them.
- `CreateNextlyOptions.projectType` is now `"blank" | "plugin"`; `approach` and `branch` are
  deprecated and change nothing.
