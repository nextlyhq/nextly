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

The shared primary button keeps its label readable while the pointer is on it or pressing it, in light and dark and under any brand colour. Its hover used to fade the whole button, which let the page show through and drew the label and fill together (3.96:1 in dark mode under a mid-tone brand); it now changes to a shade of the fill that keeps the label at 4.5:1 or more. The default black and white buttons look as before at rest and shift slightly lighter or darker on hover, and the sign-in, sign-up, invitation, password and first-run setup screens, the plugin page's Open settings link and the small edit and avatar buttons use the same hover. The branding stylesheet (`getBrandingCss` and the admin's own) now also writes `--nx-primary-hover`, the hovered fill for the brand's colour, and the theme and Tailwind preset define `primary-hover` (`bg-primary-hover`).
