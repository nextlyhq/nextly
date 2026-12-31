# @nextlyhq/admin

The admin panel that runs at `/admin` inside your Next.js app, for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

It is where your team edits content, manages media, users and roles, and creates content types in the admin. It runs in your app's App Router, not as a separate server.

## Install

A project made with `create-nextly-app` already has it. To add it to an existing Next.js app:

```bash
npm install --save-exact @nextlyhq/admin@alpha nextly@alpha @nextlyhq/ui@alpha
npm install @tanstack/react-query lucide-react
```

Keep `nextly`, `@nextlyhq/admin` and `@nextlyhq/ui` on the same version.

## Usage

Mount the admin on a catch-all route. The page draws the admin:

```tsx
// src/app/admin/[[...params]]/page.tsx
"use client";

import "@nextlyhq/admin/style.css";
import { RootLayout, QueryProvider, ErrorBoundary } from "@nextlyhq/admin";

export default function AdminPage() {
  return (
    <ErrorBoundary
      onError={(error, errorInfo) => {
        console.error("Admin error:", error, errorInfo);
      }}
    >
      <QueryProvider>
        <RootLayout />
      </QueryProvider>
    </ErrorBoundary>
  );
}
```

The layout beside it writes your `admin.branding` into the first HTML, so the logo, name and colours show from the first paint:

```tsx
// src/app/admin/[[...params]]/layout.tsx
import {
  ADMIN_BRANDING_ELEMENT_ID,
  adminBrandingJson,
  adminMetadataFor,
  getBrandingCss,
} from "nextly/config";

import config from "../../../../nextly.config";

const brandingCss = getBrandingCss(config.admin?.branding);
const brandingJson = adminBrandingJson(config.admin?.branding);

// Keeps the admin out of search results, and puts the favicon in the first HTML.
export const metadata = adminMetadataFor(config.admin?.branding);

export function generateStaticParams() {
  return [{ params: [] }];
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {brandingCss && (
        <style dangerouslySetInnerHTML={{ __html: brandingCss }} />
      )}
      {brandingJson && (
        <script
          type="application/json"
          id={ADMIN_BRANDING_ELEMENT_ID}
          dangerouslySetInnerHTML={{ __html: brandingJson }}
        />
      )}
      {children}
    </>
  );
}
```

`QueryProvider` is required. With the admin API route in place too, run `npm run dev` and open `http://localhost:3000/admin/setup` to create the first admin.

From your own components, the root also exports hooks that read live admin data (`useUsers`, `useRoles`, `useCollection`, `useCollections`, `useMedia`, `useMediaItem`, `useDashboardStats`, `useRecentActivity`, `useBulkMutation`, `useRowSelection`, `useDebouncedValue`), the theme and branding providers, `Toaster` and `toast`, and the UI primitives from `@nextlyhq/ui`.

## Before you use it

- **The page needs its API routes.** The admin calls `src/app/admin/api/[[...params]]/route.ts`, and the media library calls its own route beside it. Without the media route, uploads fail. The [installation guide](https://nextlyhq.com/docs/getting-started/installation#4-set-up-admin-routes) has both files.
- **Plugins import from the SDK, never from this package.** Plugin admin pages build from `@nextlyhq/plugin-sdk/admin`. `@nextlyhq/admin/kit` and its areas are internal and change without notice.

## Documentation

- [Set up the admin routes](https://nextlyhq.com/docs/getting-started/installation#4-set-up-admin-routes)
- [The admin](https://nextlyhq.com/docs/admin)
- [Customization](https://nextlyhq.com/docs/admin/customization) and [branding](https://nextlyhq.com/docs/admin/branding)
- [Schema Builder](https://nextlyhq.com/docs/schema-builder)
- [Admin UI for plugins](https://nextlyhq.com/docs/plugins/admin-ui)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/ui`](https://www.npmjs.com/package/@nextlyhq/ui): the components the admin is built from
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the API for plugins, including their admin pages

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
