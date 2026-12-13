import type { NextConfig } from "next";

import { nextlyHtmlLimitedBots, nextlyUploadHeaders } from "nextly/next";

import { playgroundCacheComponents } from "./cache-components";

// Payload-style env-conditional source-mode (see packages/next/src/withPayload/withPayload.js
// in the payloadcms/payload repo for the canonical reference).
//
// Strategy:
//   - In DEV: workspace packages are NOT in serverExternalPackages → Next.js bundles
//     them via Turbopack from the source aliases below → editing source files in
//     packages/nextly, packages/adapter-*, packages/storage-* triggers HMR. No
//     `tsdown --watch` is required for the dev loop.
//   - In PROD: workspace packages ARE in serverExternalPackages → smaller bundle,
//     no duplicate-install risk, dist/ output ships as-is.
//   - Native / third-party Node-only deps (pg, mysql2, sharp, esbuild, etc.) are
//     ALWAYS external — they cannot be transpiled by Turbopack and they must
//     stay as Node `require()` at runtime.
//
// This replaces the prior bimodal architecture (workspace packages always external,
// HMR via a bundler watcher + Node module-cache invalidation) which never reliably picked
// up server-side source edits because `serverExternalPackages` opts modules out of
// Next.js's HMR machinery entirely.

const isDev = process.env.NODE_ENV === "development";

/** The local worker limit a bounded run sets, or `undefined` when there is none. */
function localWorkerLimit(): number | undefined {
  const limit = Number(process.env.NEXTLY_LOCAL_MAX_WORKERS);
  return Number.isInteger(limit) && limit > 0 ? limit : undefined;
}

// Workspace packages that benefit from Turbopack source bundling in dev
// (HMR fires when their source files change). Loaded by Next.js itself
// at compile time, never via a dynamic `import(variable)` call.
const NEXTLY_HMR_PACKAGES = ["nextly"];

// Workspace packages that nextly loads dynamically at runtime
// via `await import(moduleId)` where moduleId is a variable (see
// packages/nextly/src/database/factory.ts). Turbopack can't resolve
// those at compile time, so they MUST stay external (= load via Node
// require from node_modules at runtime) in both dev and prod. If they
// were in transpilePackages, the bundled factory.ts would fail to
// resolve them with "Cannot find module '@nextlyhq/adapter-sqlite'".
const NEXTLY_DYNAMIC_PACKAGES = [
  "@nextlyhq/adapter-drizzle",
  "@nextlyhq/adapter-postgres",
  "@nextlyhq/adapter-mysql",
  "@nextlyhq/adapter-sqlite",
];

/**
 * Cache Components with Partial Prefetching, on unless turned off (see
 * `cache-components.ts`). Partial Prefetching is set only with it, since
 * Next.js accepts it only with Cache Components on.
 */
const CACHE_COMPONENTS = playgroundCacheComponents();

const nextConfig: NextConfig = {
  // Search engines and AI crawlers read each page's whole head in the first
  // HTML, as a Nextly site's config sets it.
  htmlLimitedBots: nextlyHtmlLimitedBots,
  // Uploads Next.js serves as static files from `public/uploads` (kept there
  // only until `nextly media move-uploads` moves them to `.nextly/uploads`)
  // carry the headers Nextly's uploads route sends: nosniff, and on an SVG
  // the policy that stops it running script when opened directly.
  async headers() {
    return nextlyUploadHeaders();
  },
  ...(CACHE_COMPONENTS
    ? { cacheComponents: true, partialPrefetching: true }
    : { cacheComponents: false }),
  // Nextly's cache handlers, as `create-nextly-app` installs them in every
  // app. They judge a stored page or read by when its render began, so a
  // write made while a render runs expires what that render stores, and the
  // first request after a write's response reads the new version. Next.js's
  // own store judges an entry by when it was stored, which would let a
  // render begun before a write stand as fresh. Resolved from the built
  // `dist`, in development too, as an installed `nextly` is.
  cacheHandler: require.resolve("nextly/cache-handler"),
  cacheMaxMemorySize: 0,
  cacheHandlers: { default: require.resolve("nextly/cache-handlers") },
  // Two dev servers on this app cannot share a build directory, and separate
  // ports do not help: the collision is on disk, not on the network. The
  // browser suite runs its own server on its own port, so it points this
  // elsewhere and a contributor's `pnpm dev:app` keeps running untouched.
  // Unset everywhere else, which leaves Next.js's own default.
  distDir: process.env.NEXT_DIST_DIR || ".next",

  // Source maps for the browser's chunks, written only when a build is made
  // for the admin bundle report (`NEXTLY_BROWSER_SOURCE_MAPS=1`): the report
  // names the modules each chunk holds through them. Off otherwise, since
  // they add to the build's time and size.
  ...(process.env.NEXTLY_BROWSER_SOURCE_MAPS === "1"
    ? { productionBrowserSourceMaps: true }
    : {}),

  // The test-fixture switch the config reads, passed to the browser bundle
  // too: the fixtures' admin modules register their components only with it
  // on, and the block fixture's must, since the editor offers every block it
  // is handed, declared or not.
  // Read as the config reads it, so anything but "1" is off. Fixed when the
  // build runs, in the server code Next.js compiles as well as the browser's:
  // a production build follows the switch as it was set then, so build and
  // start it with the same value.
  env: {
    NEXTLY_E2E_STYLE_FIXTURE:
      process.env.NEXTLY_E2E_STYLE_FIXTURE === "1" ? "1" : "",
  },

  // The browser suite's own server turns Next.js's development indicator off.
  // In development the indicator's button is injected into every document the
  // app serves, the canvas's frame included, so a keyboard walk through the
  // editor meets a tab stop inside the canvas that no deployed site has.
  // Unset everywhere else, which keeps the indicator for a contributor.
  ...(process.env.NEXTLY_E2E_DEV_INDICATORS === "0"
    ? { devIndicators: false as const }
    : {}),

  // Type-checking responsibility lives in each workspace package's own
  // `pnpm check-types` (run by CI and during dev). The playground's prod
  // build should only gate on actual bundling/compilation, not re-run
  // tsc across all transpiled workspace packages — that's redundant work
  // that surfaces pre-existing per-package type errors as build blockers.
  // Source-mode pulls admin/ui/nextly source through next build's tsc;
  // without this flag, any type error anywhere in those packages blocks
  // the playground build even though admin itself can build cleanly via
  // tsdown (which doesn't type-check). Same pattern Payload uses for the
  // same reason.
  typescript: {
    ignoreBuildErrors: true,
  },
  // Source-mode for client UI packages (admin, ui, plugin-form-builder) is
  // always on — they're transpiled from source via the resolveAlias entries
  // below in both dev and prod. (Their tsdown builds produce dist outputs the
  // playground doesn't actually consume because the aliases redirect to src.)
  //
  // Server-side workspace packages (nextly, adapters, storage) flip between
  // bundled-from-source (dev → HMR) and Node-required-from-dist (prod →
  // smaller bundle). They CANNOT be in both transpilePackages and
  // serverExternalPackages at the same time — Next.js rejects that
  // combination — so the two arrays are flipped symmetrically below.
  transpilePackages: [
    "@nextlyhq/admin",
    "@nextlyhq/ui",
    // Only in dev: HMR-eligible workspace packages bundled by Next.js
    // → HMR fires on source edits. In prod they move to
    // serverExternalPackages for a smaller bundle.
    ...(isDev ? NEXTLY_HMR_PACKAGES : []),
  ],
  // Native + third-party Node-only deps stay external always. Workspace
  // packages are external ONLY in prod (Payload pattern). In dev they're
  // bundled by Next.js via the source aliases, which is what enables HMR
  // for server files like packages/nextly/src/init/build-service-config.ts
  // and packages/plugin-form-builder/src/plugin.ts.
  serverExternalPackages: [
    "@aws-sdk/client-s3",
    "@aws-sdk/lib-storage",
    "better-sqlite3",
    "pg",
    "mysql2",
    "sharp",
    "drizzle-orm",
    "drizzle-kit",
    "bcryptjs",
    "esbuild",
    "bundle-require",
    "nodemailer",
    // DB adapters are dynamically imported by nextly at
    // runtime, so they MUST be external in both dev and prod (see the
    // comment on NEXTLY_DYNAMIC_PACKAGES above).
    ...NEXTLY_DYNAMIC_PACKAGES,
    // HMR-eligible workspace packages flip: external in prod (smaller
    // bundle), bundled in dev (HMR).
    ...(isDev ? [] : NEXTLY_HMR_PACKAGES),
  ],
  experimental: {
    // Page data is collected by a pool of one worker per CPU unless this is
    // set, and that pool runs inside one turbo task: a local run bounded to
    // two workers still started seven, and ran out of memory. The local
    // worker limit (scripts/bounded.mjs) sets it; unset, as in CI, Next keeps
    // its own default.
    cpus: localWorkerLimit(),
    // Next.js type-checks and loads its config through the project's own
    // TypeScript CLI rather than TypeScript's library API. That is the 16.4
    // default, stated here so it cannot change underneath: a TypeScript with no
    // library API (7.0) works only this way.
    useTypeScriptCli: true,
    // The upgrade reminder ends a build with exit 1 when it finds an advisory
    // and a coding agent's environment is set, whatever `CI` says. This app is
    // built by tests and by agents working on the repository, never by a user
    // who should be told to upgrade, so it is off here alone; a user's app
    // keeps Next.js's default.
    agentUpgrade: false,
    // Turbopack's garbage collector removes cache entries nothing reaches any
    // more, so `.next` stops growing across dev sessions and builds. Off by
    // default in 16.4.
    turbopackGc: true,
  },
  turbopack: {
    resolveAlias: {
      // @admin/* is admin's own internal source path alias (admin's
      // source files use it for cross-cutting imports inside the
      // package — see packages/admin/tsconfig.json paths).
      "@admin/*": ["../../packages/admin/src/*"],
      // Source aliases for client-side packages.
      //
      // admin and plugin-form-builder MUST be aliased together: the plugin
      // registers components into admin's component registry, which only
      // works when both packages resolve to the same module instance.
      // Aliasing one without the other reproduces the F21-era "module
      // identity mismatch" that broke FormBuilder custom view registration.
      "@nextlyhq/ui": ["../../packages/ui/src/index.ts"],
      "@nextlyhq/admin": ["../../packages/admin/src/index.ts"],
      // The SDK's admin entry re-exports this one. Aliased with the root, so
      // a plugin page and the admin share one instance of every module.
      "@nextlyhq/admin/kit": ["../../packages/admin/src/kit.ts"],
      "@nextlyhq/admin/kit/core": ["../../packages/admin/src/kit/core.ts"],
      "@nextlyhq/admin/kit/document": [
        "../../packages/admin/src/kit/document.ts",
      ],
      "@nextlyhq/admin/kit/field-ui": [
        "../../packages/admin/src/kit/field-ui.ts",
      ],
      "@nextlyhq/admin/kit/media": ["../../packages/admin/src/kit/media.ts"],
      "@nextlyhq/admin/kit/plugin-parts": [
        "../../packages/admin/src/kit/plugin-parts.ts",
      ],
      "@nextlyhq/admin/kit/table": ["../../packages/admin/src/kit/table.ts"],
      "@nextlyhq/admin/kit/widgets": [
        "../../packages/admin/src/kit/widgets.ts",
      ],
      "@nextlyhq/admin/lib/component-registry": [
        "../../packages/admin/src/lib/plugins/component-registry.ts",
      ],
      "@nextlyhq/admin/lib/plugin-components": [
        "../../packages/admin/src/lib/plugins/plugin-components.ts",
      ],
      // The test entry, which the widget check's page draws its board from,
      // aliased with the rest: from `dist` it would be a second admin beside
      // the source one, with its own registries and contexts.
      "@nextlyhq/admin/testing": ["../../packages/admin/src/testing.tsx"],
      "@nextlyhq/plugin-form-builder": [
        "../../packages/plugin-form-builder/src/index.ts",
      ],
      "@nextlyhq/plugin-form-builder/admin": [
        "../../packages/plugin-form-builder/src/admin/index.ts",
      ],
      // Source aliases for server-side workspace packages — Payload-style.
      // With these in place AND the packages omitted from serverExternalPackages
      // in dev, Turbopack reads .ts directly and HMR fires on source edits.
      nextly: ["../../packages/nextly/src/index.ts"],
      "@nextlyhq/adapter-drizzle": [
        "../../packages/adapter-drizzle/src/index.ts",
      ],
      "@nextlyhq/adapter-postgres": [
        "../../packages/adapter-postgres/src/index.ts",
      ],
      "@nextlyhq/adapter-mysql": ["../../packages/adapter-mysql/src/index.ts"],
      "@nextlyhq/adapter-sqlite": [
        "../../packages/adapter-sqlite/src/index.ts",
      ],
      "@nextlyhq/storage-s3": ["../../packages/storage-s3/src/index.ts"],
      "@nextlyhq/storage-vercel-blob": [
        "../../packages/storage-vercel-blob/src/index.ts",
      ],
      "@nextlyhq/storage-uploadthing": [
        "../../packages/storage-uploadthing/src/index.ts",
      ],
      // Public sub-path imports of nextly (e.g. /runtime, /config,
      // /errors, /api, /storage, /database, /auth, /observability,
      // /next, /actions, /validation, /api/<route>, /cli/utils).
      // Mirrors the export map in packages/nextly/package.json. Without this
      // wildcard, source-mode resolves only the bare "nextly"
      // import — sub-paths still try to load from dist via package.json
      // exports and miss our source aliases.
      "nextly/*": ["../../packages/nextly/src/*"],
      // Internal path aliases used INSIDE nextly's source (mirror of the
      // "paths" block in packages/nextly/tsconfig.json). When tsdown builds
      // dist these get resolved away; in source-mode Turbopack reads .ts
      // directly and needs to know about these aliases too. Without them,
      // imports like `import { hashPassword } from "@nextly/auth/password"`
      // inside packages/nextly/src/domains/users/services/user-mutation-service.ts
      // fail with Module not found.
      "@nextly/actions": ["../../packages/nextly/src/actions/index.ts"],
      "@nextly/api/*": ["../../packages/nextly/src/api/*"],
      "@nextly/auth/*": ["../../packages/nextly/src/auth/*"],
      "@nextly/collections": ["../../packages/nextly/src/collections/index.ts"],
      "@nextly/collections/*": ["../../packages/nextly/src/collections/*"],
      "@nextly/database/*": ["../../packages/nextly/src/database/*"],
      "@nextly/di/*": ["../../packages/nextly/src/di/*"],
      "@nextly/errors": ["../../packages/nextly/src/errors/index.ts"],
      "@nextly/hooks/*": ["../../packages/nextly/src/hooks/*"],
      "@nextly/lib/*": ["../../packages/nextly/src/lib/*"],
      "@nextly/schemas/*": ["../../packages/nextly/src/schemas/*"],
      "@nextly/scripts/*": ["../../packages/nextly/src/scripts/*"],
      "@nextly/services/*": ["../../packages/nextly/src/services/*"],
      "@nextly/storage": ["../../packages/nextly/src/storage/index.ts"],
      "@nextly/storage/*": ["../../packages/nextly/src/storage/*"],
      "@nextly/types/*": ["../../packages/nextly/src/types/*"],
      "@nextly/validation": ["../../packages/nextly/src/validation/index.ts"],
      "@nextly/validation/*": ["../../packages/nextly/src/validation/*"],
      // The root layout imports `@/nextly/cached-read`, the app's "use cache"
      // read function, which registers it, and how Nextly starts, for every
      // route (`<SiteCode>` refuses to read under Cache Components without
      // it). Next.js refuses to compile `"use cache"` with Cache Components
      // off, so that leg points the import at a variant that registers only
      // how Nextly starts. An exact key, so it takes precedence over
      // tsconfig's `@/*` wildcard, which type-checking follows to the Cache
      // Components file.
      ...(CACHE_COMPONENTS
        ? {}
        : {
            "@/nextly/cached-read":
              "./src/nextly/cached-read.cache-components-off.ts",
          }),
      // Stubs / native-deps resolution. pg + mysql2 stubs predate this commit
      // and remain load-bearing for Turbopack's optional-peer-dep handling
      // inside nextly.
      pg: "pg",
      // The mysql2 stub stands in only on SQLite and PostgreSQL: on MySQL the
      // adapter needs the real driver, which stays external.
      ...(process.env.DB_DIALECT === "mysql"
        ? {}
        : {
            "mysql2/promise": "./src/stubs/mysql2-stub.js",
            mysql2: "./src/stubs/mysql2-stub.js",
          }),
      // CSS files come from dist (the build-css.mjs pipeline applies
      // the .nextly-admin scoping post-process and runs a watch loop so
      // the dist file stays fresh during dev). With @nextlyhq/admin
      // aliased to src above, Turbopack stops consulting admin's
      // package.json exports for subpaths — so the CSS alias is
      // load-bearing.
      "@nextlyhq/admin/style.css": [
        "../../packages/admin/dist/styles/globals.css",
      ],
    },
  },
};

export default nextConfig;
