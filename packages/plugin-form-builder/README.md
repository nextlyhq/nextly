# @nextlyhq/plugin-form-builder

Drag-and-drop form builder plugin for Nextly. Build forms visually, collect submissions, and filter them by form.

<p align="center">
  <a href="https://www.npmjs.com/package/@nextlyhq/plugin-form-builder"><img alt="npm" src="https://img.shields.io/npm/v/@nextlyhq/plugin-form-builder?style=flat-square&label=npm&color=cb3837" /></a>
  <a href="https://github.com/nextlyhq/nextly/blob/main/LICENSE.md"><img alt="License" src="https://img.shields.io/github/license/nextlyhq/nextly?style=flat-square&color=blue" /></a>
  <a href="https://nextlyhq.com/docs"><img alt="Status" src="https://img.shields.io/badge/status-alpha-orange?style=flat-square" /></a>
</p>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0 — pin exact versions in production.
> See the [plugin stability ladder](https://nextlyhq.com/docs/plugins/stability) for
> which plugin surfaces are stable and which are experimental.

## What it is

A first-party Nextly plugin that adds a visual form builder to the admin panel and a `form-submissions` collection for capturing entries. Users design forms by dragging fields onto a canvas; submissions are stored in your database and browsable in the admin.

Install this whenever you want admin-managed forms (contact, signup, newsletter, surveys) without writing a backend.

## Installation

```bash
pnpm add @nextlyhq/plugin-form-builder
```

## Quick usage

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

The plugin registers its `forms` and `form-submissions` collections itself. Don't
also add `fb.collections` to `collections`: the same slug twice stops the app
from booting with a duplicate `forms` collection.

> A `formBuilderPlugin` default-instance shortcut is also exported for cases where no customization is needed. See [the plugin docs](https://nextlyhq.com/docs/plugins/form-builder) for the full options reference.

## Admin components

The plugin's admin UI needs one import in your admin route page (a side effect
that registers the builder and submissions views):

```tsx
// app/admin/[[...params]]/page.tsx
import "@nextlyhq/plugin-form-builder/admin";
```

## What this plugin adds

- **Admin routes:** `/admin/collections/forms` and `/admin/collections/form-submissions`
- **Collections:** `forms`, `form-submissions`
- **Form lifecycle states:** Draft, Published, Closed
- **One response per person:** by email address, browser or network address, refused atomically by a keyed digest (the browser mode needs your form's script to send a token; see the docs)
- **Optional integrations:** email notifications, a `form.submission.created` webhook through Nextly's own webhooks, spam protection (honeypot, rate limit, and a reCAPTCHA v3 or Cloudflare Turnstile bot check verified on the server)

### Submission privacy

Submissions carry visitor-entered answers plus `ipAddress` and `userAgent`, so the `form-submissions` collection suppresses the default `entry.*` events (which would otherwise deliver that content to any endpoint subscribed to `entry.created` or `*`). In their place it emits a curated **`form.submission.created`** event carrying only safe metadata — which form, when, and the submission status — never the answers, IP, or user agent. Subscribe an endpoint to `form.submission.created` to be notified of new submissions without receiving their content.

Do **not** override the submissions collection with `webhooks: true`: that would re-enable the raw `entry.*` events and deliver the PII-bearing submission content. Any collection can adopt the same pattern via the `webhooks` option: `{ record: false }` suppresses the default events, and `{ record: false, emit: { event, fields } }` additionally emits a curated event carrying only the allowlisted `fields`. Recording is on by default for everything else.

A collection or single created in the **Schema Builder** can be opted out the same way, without touching code: **Settings → Advanced → Webhook recording**. The choice is stored on the entity's registry row, so it holds across restarts. For code-first entities the `webhooks` option in config remains the source of truth and is republished on every boot.

## Field types

The plugin ships 13 field types. All are enabled by default; disable any by setting it to `false` in the `fields` option.

| Type       | Description                          |
| ---------- | ------------------------------------ |
| `text`     | Single-line text input               |
| `email`    | Email address with format validation |
| `number`   | Numeric input                        |
| `phone`    | Phone number input                   |
| `url`      | URL with format validation           |
| `textarea` | Multi-line text input                |
| `select`   | Dropdown menu                        |
| `checkbox` | Single boolean toggle                |
| `radio`    | Radio button group                   |
| `file`     | File upload                          |
| `date`     | Date picker                          |
| `time`     | Time picker                          |
| `hidden`   | Hidden value (not shown to users)    |

See the [Field types reference](https://nextlyhq.com/docs/plugins/form-builder#field-types) for full options on each type.

## Main exports

- `formBuilder`: factory for customized plugin instances
- `formBuilderPlugin`: pre-configured default instance
- Field helpers: `text`, `email`, `number`, `phone`, `url`, `textarea`, `select`, `checkbox`, `radio`, `file`, `date`, `time`, `hidden`, `option`
- Server helpers: `submitForm`, `validateSubmission`, `getFormSubmissionStats`, `createFormConfig`, `validateFormConfig`, `assertValidFormConfig`
- Export utilities: `exportToCSV`, `exportToJSON`, `exportAndDownload`, `downloadFile`, `generateExportFilename`
- Collections: `formsCollection`, `submissionsCollection`
- Type exports: `FormDocument`, `SubmissionDocument`, `FormSubmission`, `FormNotification`, `EmailConfig`, `FormFieldOption`

## Compatibility

| Tool              | Version                                |
| ----------------- | -------------------------------------- |
| Node.js           | `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0` |
| `nextly`          | 0.0.x                                  |
| `@nextlyhq/admin` | 0.0.x                                  |

Plugins can break across minor versions during alpha. Pin exact versions of `nextly`, `@nextlyhq/admin`, and this plugin together.

## Documentation

- [**Form Builder plugin docs**](https://nextlyhq.com/docs/plugins/form-builder): full configuration, field options, server helpers, webhooks, exports
- [**Plugins overview**](https://nextlyhq.com/docs/plugins): how the plugin system works
- [**Email configuration**](https://nextlyhq.com/docs/guides/email): set up providers and templates for form notifications

## Related packages

- [`nextly`](../nextly): the core runtime
- [`@nextlyhq/admin`](../admin): the admin panel that hosts the builder UI

## License

[MIT](../../LICENSE.md)
