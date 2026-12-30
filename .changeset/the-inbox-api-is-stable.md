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

The Inbox's API is stable. Its REST routes (`/api/notices` with `tab`, `open`, `kind` and `group`, `/count`, `/kinds`, `/settings`, `/unread`, `/done` and `/undone`) and the Direct API's `nextly.notices` are no longer experimental, and neither is a plugin's own Inbox kind: `defineNoticeKind`, `NoticeKind`, `NoticeIntent`, `NoticeEmailTiming`, `contributes.notices`, and `ctx.notices.record` and `ctx.notices.resolve`. `noticeReaderFor` and `withRenamedNoticeKind` join them in the plugin SDK's stability ledger. An alert's `onRepeat` stays experimental.

The plugin SDK adds `AnyNoticeKind`, the type `contributes.notices` lists kinds as, for code that takes or returns a kind whatever its snapshot.

`GET /api/notices?done=true` is deprecated: it still lists the Done notices, but may be removed at 1.0. Ask for them with `tab=done`.

The Notices docs describe the whole Inbox, with every core kind at a glance and how long notices are kept, and a plugin author's page, A plugin's own Inbox kinds, has a worked example from declaring a kind to fixing its alert.
