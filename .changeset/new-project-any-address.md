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

A new project holds only what it uses, and builds its links from the address it is served on.

- The installer no longer writes `NEXT_PUBLIC_APP_URL=http://localhost:3000` into a new project. Links follow the address the site is served on, so `next dev -p 3001` gives links on port 3001. The example env file explains when to set `NEXT_PUBLIC_APP_URL` (links in emails, a fixed production address) and `NEXT_PUBLIC_SITE_URL` (where readers find the site, for canonical and SEO links). On Vercel, with neither set, the site uses Vercel's production address.
- `pnpm-workspace.yaml` is written only when pnpm installs the project, and not when the project is inside another workspace; the installer then says how to add the folder to that workspace, and leaves the install to that workspace's root.
- create-next-app's five sample pictures (`file.svg`, `globe.svg`, `next.svg`, `vercel.svg`, `window.svg`) no longer come with a new project.
- For a site on its own server or in Docker, the example env file carries `# NEXTLY_ENV=production`, with a line saying to uncomment it on the server that runs the live site. It stays commented, so a teammate who copies the example to develop never runs as production.
