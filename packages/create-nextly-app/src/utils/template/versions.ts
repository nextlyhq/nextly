/**
 * The versions a scaffolded project depends on: pinned tooling, hosting
 * packages, and the Nextly packages resolved once per dist-tag per run.
 */

import { EXACT_VERSION } from "../../lib/exact-version";
import type { NextlySource } from "../../lib/nextly-release";
import type { Host } from "../../plan/values";
import type { DatabaseType } from "../../types";

/**
 * An npm dist-tag a version is read from: `alpha` for Nextly's packages when a
 * source given on purpose asks for the active release line (see
 * {@link NextlySource}), `latest` for Next.js's own packages only.
 */
type NpmDistTag = "latest" | "alpha";

/**
 * Pinned dependency versions for generated projects.
 *
 * `next`, `eslint-config-next`, `react` and `react-dom` are not here: they
 * come from `supported-versions`, the reviewed release of each, so a project
 * never declares a Next.js or React no Nextly release was checked against.
 * The remaining versions use wide semver ranges that rarely need updating.
 */
export const PINNED_VERSIONS: Record<string, string> = {
  // Dev dependencies
  typescript: "^5",
  // The oldest Node line in this package's `engines.node`, so a scaffolded
  // project's type-check refuses an API newer than the Node it may run on.
  "@types/node": "^22",
  "@types/react": "^19",
  "@types/react-dom": "^19",
  "@tailwindcss/postcss": "^4",
  tailwindcss: "^4",
  // ESLint 10, as create-next-app writes: ESLint 9 is past end of life, and
  // `eslint-config-next` supports 10 from 16.4.0, below the reviewed release.
  // The plugin scaffold's `@eslint/js` reads the same range, since each
  // `@eslint/js` major peers on the ESLint major of the same number.
  eslint: "^10",
  // Compiles `nextly.config.ts` so the dev server and the CLI can read it.
  // An optional peer of `nextly` rather than a dependency, because nothing
  // that serves a request needs it: a production install omitting dev
  // dependencies never downloads it.
  esbuild: "^0.28.1",
  // Dependencies
  // Vercel's function helpers, for a project on Vercel with PostgreSQL or
  // MySQL (see `hostingDependencies`). One major, inside the range the
  // PostgreSQL and MySQL adapters accept as their optional peer; a test holds
  // it there, so a widened or bumped range cannot leave the adapters' peer.
  "@vercel/functions": "^4",
};

/**
 * The packages a project needs for where it will run, as name and range: the
 * one rule a fresh scaffold's package.json and the install into an existing
 * app both read, so the two cannot disagree.
 *
 * On Vercel with PostgreSQL or MySQL that is `@vercel/functions`. The adapter
 * hands its pool to `attachDatabasePool`, which keeps a function instance
 * alive until its idle connections have closed rather than suspending it with
 * them open; without the package the adapter only warns and relies on its
 * short idle timeout. SQLite has no pool to attach, and another host, or one
 * not chosen yet, needs nothing.
 */
export function hostingDependencies(
  host: Host | undefined,
  databaseType: DatabaseType
): Record<string, string> {
  if (host !== "vercel") return {};
  if (databaseType !== "postgresql" && databaseType !== "mysql") return {};
  return { "@vercel/functions": PINNED_VERSIONS["@vercel/functions"] };
}

/**
 * Dev dependencies a project needs so the dev server and the CLI can read
 * `nextly.config.ts`, as `name@range` specifiers. A fresh scaffold writes them
 * into its package.json and the existing-app path installs them, both from
 * here, so the two cannot disagree on a version.
 */
export const CONFIG_TOOLING_DEV_DEPENDENCIES: readonly [
  `esbuild@${typeof PINNED_VERSIONS.esbuild}`,
] = [`esbuild@${PINNED_VERSIONS.esbuild}`] as const;

/**
 * @nextlyhq packages whose latest version is fetched from npm at runtime.
 * This avoids having to republish create-nextly-app every time a
 * dependency package is updated.
 */
const NEXTLY_PACKAGES = [
  "nextly",
  "@nextlyhq/admin",
  "@nextlyhq/ui",
  "@nextlyhq/adapter-drizzle",
  "@nextlyhq/adapter-postgres",
  "@nextlyhq/adapter-mysql",
  "@nextlyhq/adapter-sqlite",
  "@nextlyhq/plugin-form-builder",
  "@nextlyhq/plugin-sdk",
  "@nextlyhq/eslint-plugin",
];

/** Cache so we only fetch once per channel per CLI run. */
const resolvedNextlyVersions = new Map<NpmDistTag, Record<string, string>>();

/**
 * Fetch a package's version for the given dist-tag from the npm registry.
 * On any failure (non-OK response, timeout, missing tag, thrown error) it
 * returns the requested dist-tag NAME itself (e.g. "alpha") — a valid npm
 * install spec — so a project on the alpha line never silently drops to
 * `latest`. The channel has no default: only the Nextly packages are read
 * from the registry, always on a tag their caller names.
 */
async function fetchLatestVersion(
  pkg: string,
  channel: NpmDistTag
): Promise<string> {
  try {
    const res = await fetch(
      `https://registry.npmjs.org/-/package/${encodeURIComponent(pkg)}/dist-tags`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return channel;
    const data = (await res.json()) as Record<string, string>;
    const version = data[channel];
    return version ? `^${version}` : channel;
  } catch {
    return channel;
  }
}

/**
 * Resolve all @nextlyhq/* package versions in parallel for the given dist-tag
 * channel. Results are cached per channel for the lifetime of the CLI process.
 */
async function resolveNextlyVersions(
  channel: NpmDistTag
): Promise<Record<string, string>> {
  const cached = resolvedNextlyVersions.get(channel);
  if (cached) return cached;

  const entries = await Promise.all(
    NEXTLY_PACKAGES.map(
      async pkg => [pkg, await fetchLatestVersion(pkg, channel)] as const
    )
  );
  const versions = Object.fromEntries(entries);
  resolvedNextlyVersions.set(channel, versions);
  return versions;
}

/**
 * The version each Nextly package resolves to for `source`: the one answer a
 * scaffold's package.json and a plugin's definePlugin range both read. A
 * release is every package at exactly that version, with no registry lookup;
 * the alpha line is read from the registry, a caret range over the version
 * `alpha` names; yalc resolves nothing, since it links local builds.
 */
export async function nextlyVersions(
  source: NextlySource
): Promise<Record<string, string>> {
  if (source.kind === "yalc") return {};
  if (source.kind === "release") {
    return Object.fromEntries(
      NEXTLY_PACKAGES.map(pkg => [pkg, source.cliVersion] as const)
    );
  }
  return resolveNextlyVersions("alpha");
}

/**
 * A caret range over one complete version, as {@link fetchLatestVersion} builds
 * from the registry: `^1.2.3` or `^0.0.2-alpha.66`.
 */
const CARET_VERSION = /^\^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * The range a scaffolded plugin declares for a Nextly package it supports.
 *
 * A semver range, never a dist-tag: pnpm 11 rejects a tag in peerDependencies
 * (ERR_PNPM_INVALID_PEER_DEPENDENCY_SPECIFICATION) and then refuses to run any
 * script in the scaffold, `pnpm dev` included. A tag is all there is offline,
 * after a failed registry lookup and under --use-yalc.
 *
 * Without a known version the range anchors on this CLI's release, which the
 * whole family shares, and not on an open `>=0.0.0`: under semver a prerelease
 * such as `0.0.2-alpha.66` satisfies only a range naming a prerelease of the
 * same version, so `>=0.0.0` would leave every installed alpha an unmet peer.
 * The open range remains only when not even the CLI's version is known.
 */
export function pluginPeerRange(
  resolved: string | undefined,
  releaseVersion: string | undefined
): string {
  if (resolved && EXACT_VERSION.test(resolved)) return `^${resolved}`;
  if (resolved && CARET_VERSION.test(resolved)) return resolved;
  if (releaseVersion && EXACT_VERSION.test(releaseVersion)) {
    return `^${releaseVersion}`;
  }
  return ">=0.0.0";
}

/**
 * Resolve the `nextly` range a scaffolded plugin declares in definePlugin
 * (`{{nextlyRange}}`), which boot checks against the running core.
 *
 * The same range its package.json declares as the `nextly` peer, from the same
 * versions the scaffold installs that core from: a range resolved from another
 * source can exclude the very core the playground boots.
 */
export async function resolvePluginNextlyRange(
  source: NextlySource
): Promise<string> {
  const versions = await nextlyVersions(source);
  return pluginPeerRange(versions["nextly"], source.cliVersion);
}
