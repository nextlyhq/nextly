---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A form refused by the server now comes back with every refused field marked and its reason
beside it, a summary of them all at the top of the form that takes focus, and every answer
the visitor gave still in its field, with or without JavaScript. On a page served by the
page builder's routes, a Form posts to its own page through a Next.js server function, so
with JavaScript off the page answers the post with itself, and with it on the form is drawn
again in place; a sent, closed or failing send, and "Go to a page", end as before. Before,
only the first refused field was named and the answers were lost.

The post goes through every check the receiving route makes, in the same order and under the
same send limit, and Next.js also refuses a post from another origin. The page that answers a
refused post carries the visitor's answers as text, never as markup, and is `no-store`: no
cache keeps it, and the page without a post stays cached as before.

A form with a file field still posts to the receiving route, which reads its files under the
form's own limits, and its no-JavaScript refusal still names the first refused field alone. So
does a form on a page drawn outside the page builder's routes. A page drawing a form that posts
to its page loads one small script, about 2 KB, which no other page loads.

The Forms plugin's page script clears a bot-check token (Turnstile or reCAPTCHA) once the
send it went with is under way, and asks for a new one, so a form answered without leaving the
page never posts a spent token again, which would have been kept as spam.

`@nextlyhq/blocks-react` adds two entries, `/form-state` (client) and `/form-send` (the
server function), and an optional `send` on `PageForms`; the `site-forms` service gains an
optional `take`. All experimental.
