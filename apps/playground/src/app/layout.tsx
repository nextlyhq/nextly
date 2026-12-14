import { SiteCode } from "@nextlyhq/plugin-page-builder/site";

import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./globals.css";
// Registers the app's "use cache" read function, and how Nextly starts when a
// read finds it not started, for every route before any of them reads,
// `/_not-found` during `next build` included: `<SiteCode>` below refuses to
// read under Cache Components without the function, and its read needs
// Nextly started. With Cache Components off, `next.config.ts` resolves this
// to a variant that registers only how Nextly starts.
import "@/nextly/cached-read";

/**
 * The document shell, and nothing else.
 *
 * A server component, which is what keeps a public page's payload to what that
 * page actually needs. The admin's client runtime — theme, query cache, error
 * boundary, command palette — is mounted by the layouts of the surfaces that
 * use it, because a root layout reaches every URL in the app and a rendered
 * blocks page has no use for any of it.
 *
 * ## Why the faces are stylesheet imports
 *
 * The faces are imported as STYLESHEETS from packages in `node_modules`, rather
 * than fetched from fonts.googleapis.com by `next/font/google` while
 * `next build` runs — which made every build depend on reaching a third party
 * and fail behind a proxy, on a locked-down runner, or offline.
 *
 * A bare package import rather than `next/font/local` pointing INTO
 * `node_modules`: a literal path asserts where the package physically lives,
 * and that assertion is false under Yarn's Plug'n'Play linker (no
 * `node_modules` at all), under npm/Yarn workspace hoisting (the package moves
 * to the workspace root), and under pnpm's own symlinked store. An import asks
 * the resolver instead, which is correct under every layout.
 *
 * The trade is `next/font`'s metric-adjusted fallback, so text can shift
 * slightly as the face arrives. The families are bound to this app's `--font-*`
 * variables in `globals.css`, which is what every rule downstream reads.
 *
 * Importing the package root ships every subset the face offers — Latin, Latin
 * Extended, Cyrillic, Vietnamese — but each `@font-face` carries a
 * `unicode-range`, so a browser downloads only the subsets the page actually
 * uses. The deployed bundle is larger than a single hand-picked file; what a
 * reader fetches is not, and a page in Cyrillic now gets its face instead of a
 * fallback.
 *
 * ## Site code
 *
 * `<SiteCode>` is mounted here, in the root layout the admin shares, which the
 * page builder's docs tell a site not to do: this harness carries it in the
 * worst place on purpose, so the browser tests prove its own guard keeps the
 * code out of the admin, the canvas and the preview wherever it is mounted.
 * Its read goes through the `"use cache"` function imported above, as the
 * page builder's docs tell a site under Cache Components to do.
 *
 * ## Why no Suspense boundary holds the body
 *
 * A boundary above the body lets Next.js send a page's first bytes, and its
 * status, before the page has decided anything, so an address that doesn't
 * exist would answer 200 to a crawler too. Without one, a crawler gets a real
 * 404 and a browser gets the route's shell, then the not-found page streamed
 * with `noindex`, as Next.js answers it.
 *
 * The public catch-all routes export `instant = false` instead
 * (`lib/public-page-segment`). Their shell is empty, since a page waits for
 * its address with no boundary above it, and it carries this layout's site
 * code read. A write after `next build` that expires that read, such as a
 * database seeded on a fresh deploy, makes Next.js draw the shell again on
 * the next visit, and it refuses an empty one there unless the route says it
 * may wait for its page.
 *
 * @module app/layout
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      /**
       * suppressHydrationWarning is needed to prevent hydration errors caused by
       * browser extensions (e.g., Bitwarden, password managers) that inject
       * attributes like `bis_skin_checked` or `__processed_*` into DOM elements
       * before React hydrates. These attributes don't affect functionality but
       * would otherwise cause React hydration mismatch warnings.
       *
       * Applied to <html> tag to suppress warnings for entire component tree.
       *
       * @see https://react.dev/link/hydration-mismatch
       */
      suppressHydrationWarning
    >
      {/*
       * suppressHydrationWarning is also required on <body> because
       * `suppressHydrationWarning` on <html> only applies one level
       * deep. Browser extensions (Bitwarden, ColorZilla, Grammarly,
       * etc.) inject attributes onto <body> directly - e.g.
       * `cz-shortcut-listen="true"` - which would otherwise trigger
       * a separate React hydration warning here.
       *
       * @see https://react.dev/link/hydration-mismatch
       */}
      <head>
        <SiteCode slot="head" />
      </head>
      <body className="antialiased" suppressHydrationWarning>
        {children}
        <SiteCode slot="body" />
      </body>
    </html>
  );
}
