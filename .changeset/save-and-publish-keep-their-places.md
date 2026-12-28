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

In the page builder, Save and Publish keep their places at the end of the top bar. Before, a moment in which the editor did not know whether you may publish, as while it asked again after a change to the site, removed Publish and put Save in its spot. When the answer came back, Publish appeared there again, so a click meant for Save could publish a half-built page. Now, while that answer is on its way, Publish keeps its place, held, with "Checking your access…"; it goes only once the answer says you may not publish. A click on Save or Publish just after it appears or moves under the pointer is also ignored for a moment (600 ms); assistive technology is told the button is unavailable meanwhile. So is a click on a review step that has just become another one: a double-click on Submit for review no longer also takes the Approve that follows it. A keyboard press still acts at once.
