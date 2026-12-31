/**
 * The `package.json` of a scaffolded project or plugin.
 */

import { nextlySource, type NextlySource } from "../../lib/nextly-release";
import { packageVersion } from "../../lib/package-version";
import type { Host } from "../../plan/values";
// The one source of the Next.js and React versions a project declares.
import { SUPPORTED_RANGES, scaffoldRange } from "../../supported-versions";
import type { DatabaseConfig, ProjectType } from "../../types";
import { PLUGIN_NODE_ENGINES } from "../plugin-node";

import { projectPluginInstalls } from "./plugin-lists";
import {
  FONT_PACKAGE_RANGE,
  FORM_BUILDER_PACKAGES,
  collectFontDependencies,
  projectHasSearchIndexScript,
  projectUsesFormBuilder,
} from "./project-features";
import {
  PINNED_VERSIONS,
  hostingDependencies,
  nextlyVersions,
  pluginPeerRange,
} from "./versions";

// ============================================================
// Package.json Generation
// ============================================================

/**
 * Generate a `package.json` string for a fresh Nextly project.
 *
 * Nextly's packages come from `source`: on the default paths this CLI's own
 * release, exactly (see {@link NextlySource}).
 *
 * @param projectName - The project name (used as package name)
 * @param database - Database configuration (adapter + driver)
 * @param source - Where the Nextly packages come from; with yalc they are left
 *   out, to be yalc-added
 * @param projectType - Selected template. Determines optional plugin deps
 *   (e.g. `@nextlyhq/plugin-form-builder` ships only with `blog`).
 * @param templateDirs - The directories being copied for this scaffold. The
 *   font packages are read from these, so they match the templates the project
 *   actually receives.
 */
export async function generatePackageJson(
  projectName: string,
  database: DatabaseConfig,
  source: NextlySource = nextlySource({ cliVersion: packageVersion() }),
  projectType: ProjectType = "blank",
  templateDirs: readonly string[] = [],
  /**
   * The project directory, once every copy has finished.
   *
   * Decides the Pagefind build step, which has to be settled against what the project HAS rather
   * than what its templates ship — see {@link projectHasSearchIndexScript}. Omitting it means
   * "there is no project on disk to ask", and no search step is emitted.
   */
  targetDir?: string,
  /**
   * Where the site will run, which adds what that host needs (see
   * {@link hostingDependencies}). Left out, the host is not known and nothing
   * is added.
   */
  host?: Host
): Promise<string> {
  // Plugins are a publishable library, not an app — different package.json.
  if (projectType === "plugin") {
    return generatePluginPackageJson(projectName, source);
  }

  // The reviewed Next.js and React, patch releases of that minor only, with
  // no registry lookup: npm's `latest` can name a minor or a major no Nextly
  // release was checked against.
  const dependencies: Record<string, string> = {
    next: scaffoldRange("next"),
    react: scaffoldRange("react"),
    "react-dom": scaffoldRange("react-dom"),
  };

  // @tanstack/react-query is externalized from admin bundle to avoid duplicate
  // instances - must be installed in the consumer project
  dependencies["@tanstack/react-query"] = "^5.62.0";

  // @nextlyhq/ui declares lucide-react as a peer, so the consumer project has
  // to provide it. Admin bundles its own copy, which does not satisfy that peer
  // under isolated node_modules layouts.
  dependencies["lucide-react"] = "^0.544.0";

  // The faces the template's own layout imports. Scaffolded as dependencies
  // because the layout loads them from `node_modules` rather than fetching them
  // from fonts.googleapis.com, which made every `next build` — including the
  // one a CI run does before its browser tests — depend on reaching a third
  // party, and fail behind a proxy or offline.
  for (const font of await collectFontDependencies(templateDirs)) {
    dependencies[font] = FONT_PACKAGE_RANGE;
  }

  if (source.kind !== "yalc") {
    // A lookup that fails falls back to the tag itself, `alpha`, never to
    // `latest`.
    const versions = await nextlyVersions(source);
    const version = (pkg: string): string => versions[pkg] || "alpha";
    dependencies["nextly"] = version("nextly");
    dependencies["@nextlyhq/admin"] = version("@nextlyhq/admin");
    dependencies["@nextlyhq/ui"] = version("@nextlyhq/ui");
    dependencies["@nextlyhq/adapter-drizzle"] = version(
      "@nextlyhq/adapter-drizzle"
    );
    dependencies[database.adapter] = version(database.adapter);
    // Form builder plugin is only included for templates that register
    // it in nextly.config.ts (currently just `blog`). Including it in
    // the blank scaffold would leave imports in the admin page that
    // resolve to an uninstalled package — `next dev` would then fail
    // with "Cannot find package '@nextlyhq/plugin-form-builder'".
    if (projectUsesFormBuilder(projectType)) {
      for (const pkg of FORM_BUILDER_PACKAGES) {
        dependencies[pkg] = version(pkg);
      }
    }
  }

  // drizzle-orm is pinned EXACTLY in the scaffold: Nextly requires 1.0.0-rc.4
  // and a user's `pnpm add drizzle-orm` would resolve npm `latest` (an older
  // line), silently breaking Drizzle's cross-instance is() checks the first
  // time they write a custom query. Pinning it here makes the required
  // version visible and correct from day one. Must match
  // scripts/drizzle-version.cjs.
  dependencies["drizzle-orm"] = "1.0.0-rc.4";

  // What the host needs, from the rule the existing-app install reads too.
  // Added under yalc as well: these come from the registry, not Nextly.
  Object.assign(dependencies, hostingDependencies(host, database.type));

  // DB drivers are regular deps of their respective adapter packages and
  // will be installed as transitive deps. No need to list them here.

  const devDependencies: Record<string, string> = {
    typescript: PINNED_VERSIONS.typescript,
    "@types/node": PINNED_VERSIONS["@types/node"],
    "@types/react": PINNED_VERSIONS["@types/react"],
    "@types/react-dom": PINNED_VERSIONS["@types/react-dom"],
    "@tailwindcss/postcss": PINNED_VERSIONS["@tailwindcss/postcss"],
    tailwindcss: PINNED_VERSIONS.tailwindcss,
    eslint: PINNED_VERSIONS.eslint,
    // Moves with `next`: the reviewed release of the same Next.js.
    "eslint-config-next": scaffoldRange("eslint-config-next"),
    // Declared HERE rather than inherited: `nextly` takes esbuild as an
    // optional peer, so nothing installs it on a project's behalf. Without it
    // the dev server cannot read `nextly.config.ts`.
    esbuild: PINNED_VERSIONS.esbuild,
  };

  // Read from the project that was just assembled, so the generated script can only name a
  // file that is actually there.
  const shipsSearchIndex = targetDir
    ? await projectHasSearchIndexScript(targetDir)
    : false;
  // A production boot refuses a configured plugin that has not been
  // installed on its database, so the build installs each one the project's
  // config registers, against the database it migrates. The install is safe
  // to repeat, so every build can run it.
  const pluginInstalls = await projectPluginInstalls(targetDir);

  // Pagefind builds the static index behind /search. DECLARED only where the
  // builder ships, because the index script invokes it through `node`, which
  // resolves from node_modules — an undeclared dependency that happens to be
  // fetched on demand by some other route would build here and fail for a user
  // whose registry or network says otherwise.
  if (shipsSearchIndex) devDependencies.pagefind = "^1.1.0";

  // NOTE: the build-script allowlist (better-sqlite3, sharp, esbuild,
  // unrs-resolver) is NOT emitted here. pnpm 11 no longer reads the `pnpm`
  // field from package.json — it warns and ignores it. The allowlist now
  // lives in pnpm-workspace.yaml (see generatePnpmWorkspaceYaml), which
  // copyTemplate writes alongside this file.
  const pkg = {
    name: projectName,
    version: "0.1.0",
    private: true,
    scripts: {
      // Dev boots Nextly in single-process mode via `next dev`. The lazy
      // per-dialect drizzle-kit import plus the in-process HMR listener
      // replaced the wrapper that previously owned the terminal, schema
      // prompts, and child supervision. `nextly dev` is gone; the only
      // supported dev command is the standard `next dev`.
      dev: "next dev --turbopack",
      // Build: migrate the database, install the plugins the config
      // registers, compile Next.js, and generate the Pagefind search index for
      // the templates that ship its builder.
      //
      // Whether that last step appears is decided HERE, from the files the
      // scaffold actually received, rather than by a shell conditional in the
      // script. Two reasons, and both were live:
      //
      // `npm run` uses cmd.exe on Windows, which has no `test` and no `true` —
      // so the `(test -f … || true)` form this replaces failed for every Windows
      // user, after `next build` had already succeeded. `&&` is all that remains,
      // and cmd.exe understands it.
      //
      // And `|| true` turned a failed index build into a successful one. The
      // search page then ships pointing at an index that was never written,
      // which fails in the browser rather than in CI.
      //
      // Every CLI step runs with `--mode production`. A deploy often builds
      // with NODE_ENV unset, and without a mode the CLI picks its environment
      // files from NODE_ENV, so it would read `.env.development` and migrate
      // the development database while the `next build` after it reads
      // `.env.production`. `nextly plugins add` copies the migrate step's
      // mode onto each install step it adds.
      build: [
        ...["nextly migrate", ...pluginInstalls].map(
          step => `${step} --mode production`
        ),
        "next build",
        ...(shipsSearchIndex ? ["node scripts/build-search-index.mjs"] : []),
      ].join(" && "),
      // Offered only where the file exists. A script that always fails is worse
      // than an absent one: it reads as a supported command.
      ...(shipsSearchIndex
        ? { "search:index": "node scripts/build-search-index.mjs" }
        : {}),
      start: "next start",
      // ESLint itself, reading the template's flat `eslint.config.mjs`, as
      // create-next-app writes it: Next.js 16 removed `next lint`, so that
      // script failed in every new project.
      lint: "eslint",
      nextly: "nextly",
      // First-time setup: sync schema + seed system permissions. Demo
      // content is seeded separately from the admin UI (visit /welcome
      // after running `pnpm dev` and completing /admin/setup).
      "db:setup": "nextly db:sync",
      "db:migrate": "nextly migrate",
      "db:migrate:status": "nextly migrate:status",
      // No `db:migrate:reset`: `nextly migrate:reset` is not a command the CLI
      // registers, so the script it generated failed for every scaffolded
      // project. `migrate:fresh` is the one that drops all tables and re-runs
      // the migrations, and it is already exposed above.
      "db:migrate:fresh": "nextly migrate:fresh",
      "types:generate": "nextly generate:types",
    },
    dependencies,
    devDependencies,
  };

  return JSON.stringify(pkg, null, 2) + "\n";
}

/**
 * Generate `package.json` for a scaffolded plugin (D44). A publishable library:
 * `dist/` ships (the embedded `dev/` playground does not — `files: ["dist"]`),
 * nextly/admin/sdk/react are peers, and devDeps cover build + test + the dev app.
 */
export async function generatePluginPackageJson(
  projectName: string,
  source: NextlySource
): Promise<string> {
  const versions = await nextlyVersions(source);
  /*
   * The fallback is the `alpha` tag, never `latest`.
   *
   * `--use-yalc` empties the version map on purpose, so every range here falls
   * back to a bare dist-tag — and the yalc installer then links a FIXED list
   * (`nextly`, admin, ui, the adapters, the template's plugins) that does not
   * include `@nextlyhq/eslint-plugin`. Whatever this names for a package
   * outside that list is what the author actually installs, and on `latest`
   * that is the 0.0.0 bootstrap placeholder: it has no `main` and no
   * `exports`, so the install succeeds and `pnpm lint` fails on the config
   * that imports it.
   */
  const range = (pkg: string): string => versions[pkg] ?? "alpha";

  // Peers go through pluginPeerRange, which never declares a dist-tag. Dev
  // dependencies keep the tag `range` falls back to, which is valid there.
  const peerRange = (pkg: string): string =>
    pluginPeerRange(range(pkg), source.cliVersion);

  const peerDependencies: Record<string, string> = {
    nextly: peerRange("nextly"),
    "@nextlyhq/admin": peerRange("@nextlyhq/admin"),
    "@nextlyhq/plugin-sdk": peerRange("@nextlyhq/plugin-sdk"),
    // The UI kit is supplied by the host admin at run time, so a plugin must
    // declare it rather than carry a copy. As a devDependency alone, tsdown
    // treats it as bundleable and inlines the whole kit into the published
    // plugin — first-party plugins declare it as a peer for this reason.
    "@nextlyhq/ui": peerRange("@nextlyhq/ui"),
    // Every React Nextly supports, as the host app may run any of them; the
    // plugin's own playground develops on the reviewed one below.
    react: SUPPORTED_RANGES.react,
    "react-dom": SUPPORTED_RANGES["react-dom"],
  };

  // devDeps cover: build (tsdown/tsc), test (vitest), lint (eslint), AND the
  // embedded dev/ playground (next + nextly + admin + sqlite adapter).
  const devDependencies: Record<string, string> = {
    nextly: range("nextly"),
    "@nextlyhq/admin": range("@nextlyhq/admin"),
    "@nextlyhq/ui": range("@nextlyhq/ui"),
    "@nextlyhq/plugin-sdk": range("@nextlyhq/plugin-sdk"),
    "@nextlyhq/adapter-drizzle": range("@nextlyhq/adapter-drizzle"),
    "@nextlyhq/adapter-sqlite": range("@nextlyhq/adapter-sqlite"),
    // The playground runs on the reviewed Next.js and React, as a new app does.
    next: scaffoldRange("next"),
    react: scaffoldRange("react"),
    "react-dom": scaffoldRange("react-dom"),
    "better-sqlite3": "^12.0.0",
    "@types/node": PINNED_VERSIONS["@types/node"],
    "@types/react": PINNED_VERSIONS["@types/react"],
    "@types/react-dom": PINNED_VERSIONS["@types/react-dom"],
    typescript: PINNED_VERSIONS.typescript,
    // The floors Nextly's own packages build and test with, so a new plugin
    // starts on releases this repository has run.
    tsdown: "^0.23.1",
    vitest: "^5.1.2",
    // Vitest's peer, declared because Yarn installs no peers: without it a
    // Yarn-scaffolded plugin installs, and then `yarn test` cannot load Vite.
    // 7.3.8 is the first 7.x past GHSA-p4f5-76q4-ffq7, a remote code execution
    // through the dev server, so the range admits no version before it.
    vite: "^7.3.8",
    eslint: PINNED_VERSIONS.eslint,
    "@eslint/js": PINNED_VERSIONS.eslint,
    // 8.56.0 is the first typescript-eslint whose peer range admits ESLint 10,
    // so the range admits no release the scaffold's own ESLint cannot load.
    "typescript-eslint": "^8.56.0",
    // The design-token rules the admin holds itself to. Shipped to the author
    // rather than documented at them: a rule that runs only in Nextly's own
    // repository governs the first-party plugins and nothing anyone else builds.
    "@nextlyhq/eslint-plugin": range("@nextlyhq/eslint-plugin"),
  };

  const pkg = {
    name: projectName,
    version: "0.1.0",
    description: "A Nextly plugin.",
    type: "module",
    main: "./dist/index.mjs",
    module: "./dist/index.mjs",
    types: "./dist/index.d.ts",
    exports: {
      ".": {
        types: "./dist/index.d.ts",
        import: "./dist/index.mjs",
      },
      "./admin": {
        types: "./dist/admin/index.d.ts",
        import: "./dist/admin/index.mjs",
      },
    },
    // Only the built library ships. The dev/ playground is never published.
    files: ["dist"],
    keywords: ["nextly", "nextly-plugin"],
    // The Node its build and test tools and the Nextly packages it installs
    // all run on, so a plugin never promises one its own `build` or `test`
    // script refuses or its install warns about.
    engines: { node: PLUGIN_NODE_ENGINES },
    scripts: {
      build: "tsdown",
      // Runs the embedded playground (next dev with dev/ as the project root).
      dev: "next dev dev --turbopack",
      "check-types": "tsc --noEmit",
      lint: "eslint .",
      test: "vitest run",
      "types:generate": "nextly generate:types",
    },
    peerDependencies,
    devDependencies,
    // What the plugin needs, read by `nextly plugins add` before any of its
    // code runs. It says what `src/plugin.ts` does: the same Nextly range
    // (the `nextly` peer, which `{{nextlyRange}}` is resolved to as well),
    // its `myPlugin()` factory and its one collection. The template's
    // `declaration.test.ts` checks the two agree, so an author who changes
    // one and not the other sees the suite fail.
    nextly: {
      format: 1,
      core: peerDependencies.nextly,
      databases: ["postgresql", "mysql", "sqlite"],
      plugin: { export: "myPlugin", call: true },
      collections: ["examples"],
    },
    // Native build-script allowlist is NOT emitted here: pnpm 11 ignores the
    // package.json `pnpm` field. It lives in pnpm-workspace.yaml instead (written
    // by copyPluginTemplate via generatePnpmWorkspaceYaml).
  };

  return JSON.stringify(pkg, null, 2) + "\n";
}
