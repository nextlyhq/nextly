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
"@nextlyhq/plugin-ai": patch
---

**The admin's menu and panels stay where they are while a page opens**

- Opening an entry or a Single gives it its row under Recent from the first draw, so the menu below no longer moves down as the page loads. Its title shows once the page has opened, and an entry that can't be opened leaves no title or row behind.
- The history of an entry whose plugin has its own menu entry, such as a form, keeps its side panel while the page loads.
- On a phone, the account menu, Help and the Inbox open inside the screen.
- The environment label's button names the details it opens, for screen readers.
- On a very short window, the account button's focus ring shows whole when the keyboard reaches it.
- The dashboard's cards no longer move down as **Set up your project** loads for the first time.
