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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

Each person who may edit Page Builder pages has one alert in their Inbox while
connected fields need fixing: "2 missing fields in the Page Builder", linking
to the site-wide list. It counts only what that person may see, the same number
as their Missing fields list and the dashboard's Needs attention line, follows
the count as fields are fixed, leaves a person's Alerts as soon as nothing is
left for them, and is marked fixed once none is left at all. It isn't emailed
unless the person turns that on.

Plugins can read as the person a notice is shown to with `noticeReaderFor`
from `@nextlyhq/plugin-sdk`: given the user id a notice kind's `readable` or
`visible` is handed, it answers the identity a route's caller resolves to, the
reader core's own notices use, or `null` for an account that is gone or
deactivated. A read made with it honours the site's field rules, including one
that reads a claim of the user such as its role. It is meant to be stable.

A plugin's alert may also ask core to open it again when the same problem
comes back after it was fixed: `ctx.notices.record` takes an optional
`onRepeat: "reopen"` for an alert (experimental, like the rest of
`ctx.notices`).

A plugin whose notice kind names one of its collections can keep it addressed
through a host's `.rename()` with `withRenamedNoticeKind` from
`@nextlyhq/plugin-sdk`, which the Page Builder and the Form Builder now both
use; it is meant to be stable.
