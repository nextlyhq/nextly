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

The Inbox's Alerts tab now holds site problems, and an alert stays until it is fixed.

- Each kind of Inbox item declares what it is for: what a person did goes to **For you**, a problem
  on the site goes to **Alerts**. Release notices (a release that stopped or missed its time) are
  now critical alerts; workflow notices stay in For you with their read state.
- An alert stays in Alerts, marked "stays until fixed", until the part of the site it came from
  says the problem is over, and is then fixed for everyone who received it and leaves the popover.
  A release alert is fixed once the release is scheduled again, cancelled or published.
- While a critical alert is open, the Inbox button carries a red mark and says "1 critical alert"
  to screen readers, even with nothing unread. The Alerts tab counts open alerts; the Inbox's own
  number is unread items, where an alert counts only while it is open.
- An open alert can't be marked Done. The same item recorded again with new content replaces the
  old one (new text, back on top, unread again); an identical repeat changes nothing. Items of a
  kind that groups (by address, form, job kind or plugin) show as one row with their count.
- Nobody is told about their own action.
- `nextly migrate` adds the Inbox's columns to `nextly_notices` and carries existing notices over.
- Experimental API additions: `GET /api/notices` gains `open` and `done` and returns `intent`,
  `critical`, `updatedAt`, `resolvedAt`, `doneAt` and `group`; `GET /api/notices/count` returns
  `{ total, forYou, alerts, critical }`; new `POST /api/notices/done` and `/undone`; the Direct
  API gains `notices.counts`, `markDone` and `markUndone`. A notice kind now declares `intent`
  and `label`, and may declare `critical`, `audience`, `channels`, `group` and `resolve`.
- Changed: `GET /api/notices/count` always counts unread items now, an alert only while it is
  open. Its `unread` parameter is no
  longer needed and is ignored; a caller that asked without it for every notice gets the unread
  total instead. Its `alerts` is the open alerts, read or not, rather than the unread ones. Read
  the list's `total` for how many notices a tab holds.
