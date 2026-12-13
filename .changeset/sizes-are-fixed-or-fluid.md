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

A size in Design is Fixed or Fluid, in plain words. Every size editor (type sizes, spacing, radius, content width and other sizes) has a "Fixed / Fluid" switch: Fixed is a number and its unit menu; Fluid is "On small screens" and "On large screens", a sentence such as "16px at 360px, growing to 24px at 1280px", and "Change range". A fluid value written by hand, such as the built-in section padding, reads "Custom fluid size" with its smallest and largest sizes instead of its code, and switching it to Fluid turns it into its nearest two sizes. A size no longer shows a "Light" label, since only colors and shadows have a dark value. A new type size starts in rem, as the built-in ones are. The Type tab's range is now "Screen sizes for fluid text": "Starts growing at" (about a phone) and "Stops growing at" (about a laptop), a bar from phone to laptop, a note that fluid spacing uses the same screen sizes, and an example from the site's own sizes. "Change range" opens the same two fields beside the editor. Stored values and published CSS don't change.
