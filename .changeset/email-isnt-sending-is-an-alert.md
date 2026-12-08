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
"@nextlyhq/mcp": patch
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

When the site's email isn't going out, super admins and people who may change the email settings now get one "Email isn't sending" alert in the Inbox, linked to the email settings. It holds while the provider keeps failing (it can't be reached, or refuses the site's key or login, and nothing has been sent since), while an email waits more than 15 minutes past its time because the jobs aren't running, or, in production, while emails are only written to the server log because no provider is set up. One address refused, a template that can't be shown, or a queued email the site can no longer read doesn't count. It says roughly how many emails haven't been sent ("10 or more", "100 or more") and is never emailed: in a person's notification settings its row says "can't email this one". Queued email raises it, and it stays open until an email reaches someone after the outage began: a queued email, a direct `nextly.email.send`, or the provider's test. Cancelling the failed emails, or their removal after seven days, doesn't close it. The dashboard's Needs attention lists the same problem, by the same rule, with the exact count up to 99 ("99+" above).
