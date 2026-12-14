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
---

"Set up your project" now walks a new site through six first steps, then the content steps where they apply: "Create your admin account" (done), "Set up email", "Check image storage", "Add sample content", "Pick a style" and "Invite your team", followed by "Create a collection", "Add your first entry" and "Fill in your Singles". Each step is still ticked from the site's data.

- **Set up email** is ticked once the default email provider is on and a test send from it in Settings › Email was accepted. Its hint says why an installed plugin needs email, in that plugin's own words.
- **Check image storage** shows where images go to storage that needs keys, or where the site runs on Vercel with images in the project folder. "Check" writes one small file, reads it back and deletes it. A failure names the variable that isn't set, never its value. On Vercel with the project folder, it warns that those images are lost on every deploy.
- **Pick a style** shows "Later" until the style presets exist, and isn't counted.
- **Every step but the account can be skipped and restored**, per person. A skipped step leaves the total, which now reads "N of M done · K skipped". "You're all set" says how many were done and skipped, keeps each skipped step below it with Restore, and restoring one brings the card back.
- **Existing sites:** a card that already said "You're all set" stays retired. A card still showing gains the new steps and keeps its skips and sample-content state. Sample content someone declined with the old "No thanks" stays declined for the whole site and reads as done; Skip is now per person and can be restored.

Plugins can now say they send email. `definePlugin` takes an optional `sendsEmail: { reason }` (experimental), and the package declaration gains the same optional `sendsEmail`, still in format 1; the declaration check compares the two. An optional key added to the declaration keeps the format number: `readPluginPackageDeclaration` now reads past a key it doesn't know and returns the rest, while `checkPluginPackageDeclaration` and `pluginPackageDeclarationJsonSchema()` still refuse one, so a misspelt key fails in a plugin's own tests. `readPluginPackageDeclaration` takes `{ unknownKeys: "refuse" }` for the strict reading. Nextly 0.0.2-alpha.81 to alpha.88 refuse any key they don't know, so a plugin declaring `sendsEmail` adds only to this release and later. The form builder plugin says it sends email ("your forms send email"), with its notifications on or off, since a submission's Resend sends one either way.

The setup step vocabulary in `nextly/config` stays experimental and gains the `account`, `email`, `storage` and `style` kinds. A setup answer now carries `skipped`, and `done` counts only steps that are done.
