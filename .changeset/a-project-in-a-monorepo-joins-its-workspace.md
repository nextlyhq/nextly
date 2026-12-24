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

A project made with `create-nextly-app` inside a monorepo now offers to join its workspace. The CLI finds the workspace above the folder within the same repository (a `pnpm-workspace.yaml`, or a `package.json` with `workspaces`) and installs with the workspace's package manager, whichever command started it; `--package-manager` naming another is refused. It asks whether to add the folder to the workspace's list (yes by default). On yes it adds the exact path, keeping the file as it was everywhere else, allows the native builds in the workspace's settings, and installs from the root. Without a terminal or with `--yes`, the workspace is left unchanged unless `--join-workspace` is given, and the steps to join are printed. pnpm, npm and Bun workspaces are joined; for Yarn, the steps are printed. In a Turborepo, `turbo.json` is left as it is, and the CLI prints what the pipeline needs.
