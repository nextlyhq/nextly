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

In the page builder's Style tab, Padding and Margin are now two linked rows, "Top & bottom" and "Sides". "Set each side" shows Top, Right, Bottom and Left on their own rows, and "Link sides" links them again, keeping the top and left values. Each row picks one of the site's named spacing steps (on a Section: None, Compact, Normal and Roomy, then the site's other spacing values) or "Custom…", a number with its unit, shown as "Custom · 24 px". A row with no value of its own shows the value in force, greyed, with where it comes from ("Normal · site default"), never a dash; a value set on the block has a dot and a Reset beside it; a step that grows with the screen says so under the rows ("Roomy grows with the screen: 72 px on phones to 120 px on desktop. Now 96 px."), and CSS names show only while "Show CSS names" is on. The spacing box diagram and its popup are gone, and a container's Gap shows the space in force between its blocks ("Default gap") instead of an empty box. What a stored spacing value means is unchanged, including a Section's stored Compact or Roomy.
