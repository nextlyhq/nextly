# @nextlyhq/plugin-form-builder

Build forms and capture submissions with the official Form Builder plugin for
[Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

Build forms with 14 field types, in the admin or in code, and show or hide fields by conditions.
Spam checks are on by default. Send emails on each answer, and export answers as CSV or JSON.

## Install

```bash
npm install --save-exact @nextlyhq/plugin-form-builder@alpha @nextlyhq/plugin-sdk@alpha
```

Use the same version as your other Nextly packages. `@nextlyhq/plugin-sdk` is a peer dependency
that a new Nextly project does not have. The other peers (`@nextlyhq/admin`, `@nextlyhq/ui`,
`@tanstack/react-query`, `lucide-react`, `next` and `react`) come with a new project. If one is
missing, the admin screen breaks rather than the install failing.

## Usage

Register the plugin in `nextly.config.ts`:

```ts
import { defineConfig } from "nextly/config";
import { formBuilder } from "@nextlyhq/plugin-form-builder";

const fb = formBuilder({
  notifications: { defaultFrom: "noreply@example.com" },
});

export default defineConfig({
  plugins: [fb.plugin],
  collections: [
    /* your own collections only */
  ],
});
```

Then load its admin components in your admin page:

```tsx
// app/admin/[[...params]]/page.tsx
import "@nextlyhq/plugin-form-builder/admin";
```

Restart the app. **Forms** and **Submissions** appear in the admin sidebar, and **Create
New** under Forms opens the form builder.

## Before you use it

- **The plugin adds its own collections**, `forms` and `form-submissions`. Don't also add
  `fb.collections` to `collections`: the duplicate `forms` collection stops the app from booting.
- **Spam checks.** A honeypot and a rate limit (10 submissions per 60 seconds per IP address and
  form) are on by default. With several server instances and no shared rate-limit store, each
  instance counts on its own. A reCAPTCHA v3 or Cloudflare Turnstile check needs your own keys.
- **Submissions hold personal data**: the answers, plus the IP address and user agent. The
  submissions collection sends no `entry.*` webhook events. Subscribe an endpoint to
  `form.submission.created` instead: it says which form and when, never the answers. Don't set
  `webhooks: true` on the submissions collection, which would send the answers in `entry.*`
  events.
- **Conditions on page builder pages.** A form placed on a page builder page shows every field,
  whatever its condition. The server ignores answers to a field whose condition isn't met.
- **Not covered:** multi-step forms and payments.

## Documentation

- [Form Builder plugin](https://nextlyhq.com/docs/plugins/form-builder): options, field types,
  submissions, emails, spam checks, webhooks and export
- [Plugins](https://nextlyhq.com/docs/plugins)
- [Requirements](https://nextlyhq.com/docs/getting-started/installation#requirements)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/admin`](https://www.npmjs.com/package/@nextlyhq/admin): the admin panel that hosts
  the form builder
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder):
  places forms on pages with its Form block

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
