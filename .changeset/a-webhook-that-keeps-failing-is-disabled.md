---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

A webhook endpoint that keeps failing is now disabled by Nextly, and the people who manage
webhooks are told once.

- When an endpoint's deliveries have failed for good 5 times in a row and the run of failures
  began 24 hours ago or more, the next delivery that fails for good disables it. Nextly
  records when and why, ends the deliveries still waiting for it, and sends one email,
  "Webhook disabled: {name}", to every person who may manage webhooks (its creator among
  them while they still may). The day is counted from the run's first failure; idle time
  before it does not count. A test send, a delivery to an endpoint already off, and one whose
  event can't be sent never count, and a delivery that arrives ends the run.
- 12 hours into a run, the endpoint reads as failing, with the earliest time it can be
  disabled.
- While it is disabled, the events it would have received stay in the outbox as missed
  events, the deliveries it ended included. After it is enabled again, they can be resent once
  (`POST /admin/api/webhooks/:id/missed-events/resend`) or the offer declined
  (`.../missed-events/decline`); nothing is resent by itself. Missed events older than the
  outbox keeps (30 days by default) can't be resent.
- Endpoint reads gain `failing` and `switchedOff`, both experimental. Server code can read
  endpoints with the new experimental `nextly.webhooks.list()` and `nextly.webhooks.get({ id })`,
  in the same shape and, with `overrideAccess: false`, under the same permission as REST.
- The email is queued with the switch-off, so it exists exactly when the switch-off does, and
  is sent by the next background jobs run.

What changes for an existing site: the count starts with the first delivery that fails for
good after the upgrade, so an endpoint that was already failing every delivery is marked
failing 12 hours later and disabled at its first delivery that fails for good a day or more
after the upgrade. The webhooks table gains five nullable columns (`failure_count`,
`failing_since`, `switched_off_at`, `switched_off_reason`, `switched_off_until`), added by
`nextly migrate` like any core table change; no row is rewritten.
