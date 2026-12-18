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

A request held for the approval page can now be read and decided by the person it is for, through two new session-only routes: `GET /api/approvals/<id>` answers the request as the page shows it (another person is told only that it isn't theirs), and `POST /api/approvals/<id>/decision` with `{ "approve": true | false }` approves or refuses it. An approved short plan runs while the decision is answered, and the answer carries how it ended; a long plan is let go to its background run and answered as running (202). Approving needs the permission of every operation it holds and AI access above Off, checked again at the moment of approval; refusing always works. A second decision, or one past the request's hour, is answered 409. API keys, agent passes and command-line sign-ins are refused as person-only, and a decision from another site's page is refused. The decision records whether it was made on a phone or in a browser, the device, and the approximate place, and the approved run's Activity rows name the approval. The admin page that uses these routes comes later.
