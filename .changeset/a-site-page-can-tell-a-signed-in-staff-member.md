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

A page of your site, outside the admin, can now tell whether a staff member is signed in to the admin, and who. Call `getSignedInStaff()` from `nextly/auth` in a server component, route handler or server action; it answers `{ id, name, roles }` (role slugs) or `null`. When nobody is signed in, `redirectToStaffSignIn({ returnTo })` sends the visitor to the admin's sign-in page and back to a path on your site. Both are `@experimental`.

It reads a "staff signed in" marker that sign-in and each refresh now set on the whole site (`__Host-nextly_staff` over HTTPS, `nextly_staff` in development). The marker is signed with a key of its own, and is refused everywhere a session is read. It lasts as long as the access token, and ends with the sign-in. The session's own cookies keep their paths: the session still never leaves `/admin`.

The admin's sign-in page can now return to a page of the site outside the admin, held to a path on the same site, never another origin.

**Compatibility:** nothing to change. Someone already signed in gets the marker at their next token refresh, within 15 minutes. The authentication guide's route samples now live under `app/admin/api/`, because a route at `app/api/...` never receives the session cookie: if you copied the old sample, move your route under `/admin`, or read staff with `getSignedInStaff()`.
