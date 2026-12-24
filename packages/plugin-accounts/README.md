# @nextlyhq/plugin-accounts

Experimental site accounts for visitors, for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> This package is experimental: its exports may change between alpha releases.

An experimental accounts plugin lets a site's visitors sign up, sign in and look after their own
account, never reaching the admin. Visitors verify their address, reset and change their
password, change their address and delete their account. Staff see and manage the accounts in
the admin.

## Install

```bash
npm install --save-exact @nextlyhq/plugin-accounts@alpha @nextlyhq/plugin-sdk@alpha
```

Use the same version as `nextly`. `@nextlyhq/plugin-sdk` is a peer dependency that a new Nextly
project does not have. `next` and `react` are optional peers, needed only for the
`@nextlyhq/plugin-accounts/next` entry.

## Usage

Add the plugin to your config with the site's own origin, which every link in an email is built
on:

```ts
import { defineConfig } from "nextly";
import { accounts } from "@nextlyhq/plugin-accounts";

export default defineConfig({
  plugins: [accounts({ origin: "https://example.com" })],
});
```

Then run `nextly migrate:create` and `nextly migrate` for the collections it adds. A visitor can
now sign up through the plugin's REST endpoints, server actions or server functions.

### Server functions

`accountsServer()` gives server code a typed function for every visitor action: `signUp`,
`verifyAddress`, `resendVerification`, `removeUnverifiedAccount`, `signIn`, `signOut`,
`signOutEverywhere`, `requestPasswordReset`, `resetPassword`, `changePassword`,
`changeAddress`, `confirmAddressChange`, `cancelAddressChange`, `deleteAccount`,
`acceptInvitation` and `currentAccount`. For the site's own code only, it adds `invite`,
`withdrawInvitation`, `endAccountSessions`, `deactivateAccount`, `reactivateAccount` and
`accountStatus`.
Another plugin reaches the same functions with `accountsServices(ctx)`.

Each takes the visitor, read from a request with `server.visitorFrom(request)`, and answers the
cookie changes for you to write, which `server.cookieWrite(change)` turns into a name, a value
and options. A refusal is thrown with one of the plugin's `ACCOUNTS_*` codes.

### Next.js

`@nextlyhq/plugin-accounts/next` is the only entry that imports Next.js.

- **Server actions** for every visitor action (`signInAction` and the rest), shaped for React's
  `useActionState`, so forms work before JavaScript loads. Re-export them from a `"use server"`
  file of your own. A `next` form field sends the visitor on afterwards, only to a path on your
  origin.
- **`requireAccount({ returnTo })`** answers the signed-in account in a server component, or
  sends the visitor to sign in and back. `currentAccount()` answers the account or `null`.
- **Pages an email link lands on** spend the link only when the visitor confirms with a form,
  never on opening. By default the link's token stays in the page's address, where your page
  reads it from `searchParams`, as before. **We recommend `linkTokens: "cookie"`**, which takes
  it out:
  1. Wire your site's Proxy (`proxy.ts` handing requests to `createNextlyProxy(config)`, as the
     Proxy docs show).
  2. In each link page, read the token with `linkPageToken`, not from `searchParams`:
     `const link = await linkPageToken(options, "reset", await searchParams)`. Send `link.token`
     in the form's hidden `token` field, and where it is `null` show `link.message` in place of
     the form ("Your browser didn't keep this link…"). It works with the option off too, so
     change the pages first.
  3. Then pass `linkTokens: "cookie"` to `accounts()`.

  With it on, the plugin answers a visitor arriving from the link with a redirect to the same
  page without the token, keeps the token for 10 minutes in an HTTP-only cookie of that page's
  own, and gives the page its referrer rule. `link.token` is then empty and the plugin's actions
  and REST endpoints read the cookie, so the page, its scripts and what it loads never hold the
  token; a code the form sends is used as it is. The one request that opens the link still
  carries it, so your own server sees it once, in that request and its access log. A
  confirmation that went through clears the cookie; a second link of the same kind, opened
  before then, replaces the first. A page still reading `searchParams` finds no token once the
  option is on, which is why it is off by default.

  With the option off, or without the Proxy, set `linkPageHeaders(options)` in `next.config`'s
  `headers()`: what these pages load, from your site or another, is then told the site's address
  only, never the page's with the link's token. `export const metadata = linkPageMetadata` on
  each page sends the same rule; the tag alone makes the form work, but the page's first loads
  can still carry its full address, token included, to your own server. Don't set `no-referrer`
  on them yourself: the form would fail until the page's JavaScript has loaded.
  If your site renders the page builder's `<SiteCode>` in a layout that also holds these pages,
  keep its scripts off them: the referrer rule doesn't stop a script on the page from reading a
  token in the address or the form. Name them in `skip` from the same options, and keep `/admin`,
  since your list replaces that default:
  `<SiteCode slot="head" skip={["/admin", ...linkPageHeaders(options).map(rule => rule.source)]} />`.
  That is all six pages at the paths you gave them, and one `<SiteCode>` naming a path skips it in
  both places. On a site with a Next.js `basePath`, your page paths include it, since the links
  are built on them, and `skip` adds it again: take it off them first.

### Invite-only sites

Close sign-up, and invite people from your own server code:

```ts
import { accounts, accountsServer } from "@nextlyhq/plugin-accounts";

// In nextly.config.ts:
accounts({ origin: "https://example.com", signUp: "closed" });

// In your server code:
const server = await accountsServer();
const { link, expiresAt } = await server.invite({
  address: "dana@example.com",
  name: "Dana Reyes",
  data: { personId: "p-17" },
});
```

The plugin emails the link with its `accounts-invitation` template, editable in the admin; pass
`sendEmail: false` to send `link` yourself. The link lands on `pages.acceptInvitation`
(`/account/invitation` by default), lasts `invitationLinkDays` (7 by default, 1 to 30), works
once, and is replaced by a new invitation to the same address. `withdrawInvitation({ address })`
withdraws it. The `timeZone` option (an IANA name; UTC when unset) sets the time the email gives.
Accepting creates the account with the password chosen, signs the visitor in, and tells other
plugins through `nextlyhq-plugin-accounts.invitation.accepted`.

## Before you use it

- **Run the job queue at least every 5 minutes.** Every email goes out from a background job, and
  the code in a confirmation email works for 10 minutes by default. An email that waited longer is
  sent with its link alone, by a second template ("…, sent after its code expired"): edit it too
  if you translated or branded the first. Once the link has expired, the job fails with
  `ACCOUNTS_EMAIL_LINK_EXPIRED` instead. See
  [Sending its emails](https://nextlyhq.com/docs/plugins/accounts#sending-its-emails).
- **Sign-up is open by default.** With `signUp: "closed"`, every sign-up is refused with
  `ACCOUNTS_SIGN_UP_CLOSED` (403) before anything sent is read. Accounts made earlier keep
  signing in, and `invite` works either way.
- **Server functions don't check where a request came from.** Code acting on a browser's
  request calls `server.checkOrigin(headers)` first. The REST endpoints and server actions check the origin for
  you; the REST endpoints also need a CSRF token.
- **The site-only functions take no visitor.** Never reach `invite`, `endAccountSessions`,
  `deactivateAccount` or `reactivateAccount` from a visitor's request without your own check
  that the caller may. Each of the last three is recorded in the audit log.
- **Invitations say nothing about who has an account.** An address that has one gets the same
  answer, an email asking them to sign in, and its link is refused when used. Emails to one
  address are limited to 3 in 15 minutes and 10 a day; pass `visitor` when a visitor's request
  asked for the invitation, so their limit applies too.
- **Deactivating** an account ends its sessions, voids its links and codes, cancels a pending
  address change and stops it signing in until `reactivateAccount`. `endAccountSessions` alone
  leaves links already emailed working.
- **Tell a deleted account from a deactivated one** with `accountStatus({ accountId })`: it
  answers `{ status: "active", verified }`, `{ status: "deactivated", deactivatedAt }` or
  `{ status: "deleted" }`. Clear what your site keeps for an account only on `deleted`: a
  deactivated account may be reactivated. `deleted` is also the answer for an id that never named
  an account, since deleting one keeps nothing of it. Core's `principals.byId` answers `null` for
  both, because its answer acts as the person.
- **Sessions last across browser restarts** until the visitor signs out or the session runs
  out. Say so beside the sign-in button, so a visitor on a shared computer knows to sign out.
- **Staff access.** Only Admin holds the plugin's `read-accounts` and `manage-accounts`
  permissions by default.

## Documentation

- [Accounts plugin](https://nextlyhq.com/docs/plugins/accounts)
- [Signed-in people](https://nextlyhq.com/docs/plugins/signed-in-people)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core, whose signed-in people and
  one-purpose links this plugin uses
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the SDK this
  plugin is built on

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
