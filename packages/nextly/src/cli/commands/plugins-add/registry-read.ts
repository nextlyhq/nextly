/**
 * Reading a plugin package from the package registry before anything is
 * installed: every version's package.json (where its declaration lives), its
 * tags, when each version was published, who published it, and, from npm's
 * own registry, how often it was downloaded last week. Nothing is downloaded
 * and nothing is written: `nextly plugins add` checks and plans from this.
 *
 * The registry is the one the package manager uses: `npm_config_registry`,
 * which npm, pnpm and yarn set for the scripts they run and a person may set
 * themselves, or npm's public registry.
 *
 * @module cli/commands/plugins-add/registry-read
 */
import rcompare from "semver/functions/rcompare.js";
import valid from "semver/functions/valid.js";
import maxSatisfying from "semver/ranges/max-satisfying.js";
import validRange from "semver/ranges/valid.js";

import type { PackageManifest } from "./installed-package";

/** npm's public registry, used when no other is set. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";

/** Where npm's public registry reports downloads. */
const NPM_DOWNLOADS = "https://api.npmjs.org/downloads/point/last-week/";

/** How long one request to the registry may take before it counts as unreachable. */
const REQUEST_TIMEOUT_MS = 15_000;

/** A package as the registry describes it, as far as the plan reads it. */
export interface RegistryPackage {
  readonly name: string;
  /** Each tag (`latest`, `alpha`) and the version it points to. */
  readonly tags: Readonly<Record<string, string>>;
  /** Each published version's package.json. */
  readonly versions: Readonly<Record<string, PackageManifest>>;
  /** When the package was first published, as an ISO 8601 time, where the registry says. */
  readonly created?: string;
}

/** What the registry answered about a package. */
export type RegistryAnswer =
  | { readonly kind: "found"; readonly found: RegistryPackage }
  | { readonly kind: "missing" }
  | { readonly kind: "unreachable"; readonly reason: string };

/**
 * The package registry, as `nextly plugins add` reads it. Tests give one made
 * from fixture files (`__tests__/fixtures/plugins`), so no test reaches the
 * network.
 */
export interface PluginRegistry {
  /** The registry's address, for messages. */
  readonly address: string;
  /** The package `name`, every version of it. */
  read(name: string): Promise<RegistryAnswer>;
  /** How many times `name` was downloaded last week, or undefined where that is not known. */
  weeklyDownloads(name: string): Promise<number | undefined>;
}

/** The fetch the registry is read with: the global one, or a test's. */
export type RegistryFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The registry's address with one closing slash. */
function withSlash(address: string): string {
  return address.endsWith("/") ? address : `${address}/`;
}

/** A package's address on a registry: a scoped name keeps its `@` and escapes its `/`. */
function packageAddress(registry: string, name: string): string {
  return `${withSlash(registry)}${name.replace("/", "%2f")}`;
}

/** Only the string values of `value`, which the registry gives as an object. */
function stringsOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

/** The registry's document for a package, read into what the plan uses. */
export function registryPackageOf(document: unknown): RegistryPackage {
  const record = isRecord(document) ? document : {};
  const versions = isRecord(record.versions) ? record.versions : {};
  const time = stringsOf(record.time);
  return {
    name: typeof record.name === "string" ? record.name : "",
    tags: stringsOf(record["dist-tags"]),
    versions: Object.fromEntries(
      Object.entries(versions).filter(
        (entry): entry is [string, PackageManifest] => isRecord(entry[1])
      )
    ),
    ...(time.created === undefined ? {} : { created: time.created }),
  };
}

/** Why a request failed, in a few words. */
function reasonOf(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") {
    return `it did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The registry `env` names (`npm_config_registry`), or npm's public one,
 * read with `fetch`.
 */
export function pluginRegistry(
  options: {
    env?: Readonly<Record<string, string | undefined>>;
    fetch?: RegistryFetch;
  } = {}
): PluginRegistry {
  const env = options.env ?? process.env;
  const address = withSlash(env.npm_config_registry?.trim() || NPM_REGISTRY);
  const get: RegistryFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const request = (url: string) =>
    get(url, {
      // The whole document: the short one installers read leaves out the
      // `nextly` key and the keywords.
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  return {
    address,
    async read(name) {
      try {
        const response = await request(packageAddress(address, name));
        if (response.status === 404) return { kind: "missing" };
        if (!response.ok) {
          return {
            kind: "unreachable",
            reason: `it answered with status ${response.status}`,
          };
        }
        return {
          kind: "found",
          found: registryPackageOf(await response.json()),
        };
      } catch (error) {
        return { kind: "unreachable", reason: reasonOf(error) };
      }
    },
    async weeklyDownloads(name) {
      // Only npm's public registry reports downloads; another one is not asked.
      if (address !== NPM_REGISTRY) return undefined;
      try {
        const response = await request(`${NPM_DOWNLOADS}${name}`);
        if (!response.ok) return undefined;
        const body: unknown = await response.json();
        return isRecord(body) && typeof body.downloads === "number"
          ? body.downloads
          : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** The published versions of `found`, newest first. */
export function versionsNewestFirst(found: RegistryPackage): string[] {
  return Object.keys(found.versions)
    .filter(version => valid(version) !== null)
    .sort(rcompare);
}

/**
 * The version `nextly plugins add` would install: the one asked for (a
 * version, a tag or a range), or else the one `pinned` names (a Nextly
 * package goes in at the version of the site's nextly), or else the `latest`
 * tag. Undefined where the registry has no such version.
 */
export function versionToInstall(
  found: RegistryPackage,
  wanted: string | undefined,
  pinned: string | undefined
): string | undefined {
  const published = (version: string | undefined) =>
    version !== undefined && version in found.versions ? version : undefined;
  if (wanted !== undefined) {
    const tagged = found.tags[wanted];
    if (tagged !== undefined) return published(tagged);
    if (valid(wanted) !== null) return published(wanted);
    if (validRange(wanted, { includePrerelease: true }) === null) {
      return undefined;
    }
    return (
      maxSatisfying(Object.keys(found.versions), wanted, {
        includePrerelease: true,
      }) ?? undefined
    );
  }
  if (pinned !== undefined) return published(pinned);
  return published(found.tags.latest) ?? versionsNewestFirst(found)[0];
}

/**
 * The newest published version within `range`, for a companion package, or
 * undefined where none is.
 */
export function newestInRange(
  found: RegistryPackage,
  range: string
): string | undefined {
  return (
    maxSatisfying(Object.keys(found.versions), range, {
      includePrerelease: true,
    }) ?? undefined
  );
}

/** Who published `version` of `found`, as the registry records it. */
export function publisherOf(
  found: RegistryPackage,
  version: string
): string | undefined {
  const manifest = found.versions[version];
  const user = manifest?._npmUser;
  if (isRecord(user) && typeof user.name === "string") return user.name;
  const maintainers = manifest?.maintainers;
  if (Array.isArray(maintainers) && isRecord(maintainers[0])) {
    const name = maintainers[0].name;
    if (typeof name === "string") return name;
  }
  return undefined;
}
