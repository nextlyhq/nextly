/**
 * Reading a plugin package from the package registry before anything is
 * installed: every version's package.json (where its declaration lives), its
 * tags, when each version was published, who published it, and, from npm's
 * own registry, how often it was downloaded last week. Nothing is downloaded
 * and nothing is written: `nextly plugins add` checks and plans from this.
 *
 * The registry is the one the package manager would install the package
 * from, read from the same settings: `npm_config_*` in the environment, then
 * the project's `.npmrc`, then its workspace root's, then the person's own
 * `~/.npmrc`, with a scope's
 * own registry (`@acme:registry=...`) before the default one, and the
 * registry's credentials (`//host/:_authToken`, `:_auth`, or `:username` with
 * `:_password`) sent to that registry alone, and only over https or to one on
 * this machine. The person's file is the one `userconfig` names, where it is
 * set.
 *
 * @module cli/commands/plugins-add/registry-read
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import rcompare from "semver/functions/rcompare.js";
import valid from "semver/functions/valid.js";
import maxSatisfying from "semver/ranges/max-satisfying.js";
import validRange from "semver/ranges/valid.js";

import {
  holdsCredentials,
  registryAddressFault,
  registryUrl,
  shownRegistry,
} from "../registry-address";
import { detectPackageManager } from "../upgrade-packages/package-manager";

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
  | { readonly kind: "unreachable"; readonly reason: string }
  /**
   * The settings hold credentials for the registry, whose address is plain
   * http to another machine: it was not asked.
   */
  | { readonly kind: "not-https" };

/**
 * The package registry, as `nextly plugins add` reads it. Tests give one made
 * from fixture files (`__tests__/fixtures/plugins`), so no test reaches the
 * network.
 */
export interface PluginRegistry {
  /**
   * The address asked for `source`, a package's name or the web address of
   * its archive, for messages: without the name and password it may hold.
   */
  addressOf(source: string): string;
  /**
   * Whether credentials in the settings would travel over plain http to
   * another machine for `source`, a package's name or the web address of its
   * archive: its registry is not asked (`read` answers `not-https`), nor is
   * the package handed to the package manager, which would send them.
   */
  inTheClear(source: string): boolean;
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

/** The settings a `.npmrc` file holds, `${NAME}` read from `env`; none where it can't be read. */
function npmrcSettings(
  path: string,
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  const settings: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const value = line
      .slice(at + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .replace(/\$\{([^}]+)\}/g, (_, name: string) => env[name] ?? "");
    settings[line.slice(0, at).trim()] = value;
  }
  return settings;
}

/** The `npm_config_*` settings in `env`, by the name a `.npmrc` gives them. */
function environmentSettings(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const match = /^npm_config_(.+)$/i.exec(name);
    if (match && value !== undefined && value.trim() !== "") {
      settings[match[1].toLowerCase()] = value.trim();
    }
  }
  return settings;
}

/** Where the package manager reads its registry settings from: where `nextly` runs, and who runs it. */
export interface RegistrySettingsFrom {
  env?: Readonly<Record<string, string | undefined>>;
  /** The project, whose `.npmrc` is read. */
  cwd?: string;
  /** The person's home folder, whose `.npmrc` is read. */
  home?: string;
}

/**
 * The registry settings as the package manager reads them: the environment
 * over the project's `.npmrc` over the person's `~/.npmrc`.
 */
function registrySettings(from: RegistrySettingsFrom): Record<string, string> {
  const env = from.env ?? process.env;
  const fromEnvironment = environmentSettings(env);
  // The person's settings file is `~/.npmrc`, unless `userconfig` (set as
  // NPM_CONFIG_USERCONFIG or npm_config_userconfig) names another, as npm reads it.
  const userFile =
    fromEnvironment.userconfig ?? join(from.home ?? homedir(), ".npmrc");
  const project = resolve(from.cwd ?? process.cwd());
  // A package inside a workspace installs from the workspace's root, whose
  // `.npmrc` the package manager reads too, the package's own over it. The
  // root is the one the upgrade finds, by its one walk up to the repository.
  const root = resolve(detectPackageManager(project).root);
  return {
    ...npmrcSettings(userFile, env),
    ...(root === project ? {} : npmrcSettings(join(root, ".npmrc"), env)),
    ...npmrcSettings(join(project, ".npmrc"), env),
    ...fromEnvironment,
  };
}

/** The registry `name` is installed from: its scope's own, the default, or npm's. */
function registryFor(settings: Record<string, string>, name: string): string {
  const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")) : "";
  const scoped = scope === "" ? undefined : settings[`${scope}:registry`];
  return withSlash(scoped ?? settings.registry ?? NPM_REGISTRY);
}

/** `//host/path` with its host in lower case and its path as it is. */
function withHostInLowerCase(address: string): string {
  const slash = address.indexOf("/", 2);
  return slash === -1
    ? address.toLowerCase()
    : `${address.slice(0, slash).toLowerCase()}${address.slice(slash)}`;
}

/** The credential settings npm reads per registry, by the end of their key. */
const CREDENTIAL_KEYS = ["_authtoken", "_auth", "username", "_password"];

/** The `Authorization` header one registry prefix's credentials make, or undefined where they are not whole. */
function headerFrom(found: Record<string, string>): string | undefined {
  if (found._authtoken) return `Bearer ${found._authtoken}`;
  if (found._auth) return `Basic ${found._auth}`;
  if (found.username && found._password) {
    const password = Buffer.from(found._password, "base64").toString("utf8");
    const pair = `${found.username}:${password}`;
    return `Basic ${Buffer.from(pair).toString("base64")}`;
  }
  return undefined;
}

/**
 * The `Authorization` header for `asked`, a registry's address or one on it,
 * from the credentials the settings scope to it (`//host/path/:<key>`), as npm sends them: a token as
 * Bearer, `_auth` (base64 of `user:pass`) as Basic, and `username` with
 * `_password` (base64) as Basic. The longest matching prefix with whole
 * credentials wins, so a credential is sent to its own registry and to no
 * other, and a path's half-given one hides none of its host's. The address is
 * matched as it is written and as npm reads it, without a port that is its
 * scheme's own: `https://host:443/` is the registry `//host/` names. What
 * follows its path (`?`, `#`) is not compared, and a credential for one
 * package's or archive's exact path is matched too.
 */
function authorizationFor(
  settings: Record<string, string>,
  asked: string
): string | undefined {
  const spellings = [asked, registryUrl(asked)?.href ?? asked].map(address =>
    withSlash(withHostInLowerCase(address.replace(/^[a-z]+:|[?#].*$/gi, "")))
  );
  // Each registry prefix's credentials, by key. The setting's name is read in
  // lower case (one set in the environment comes that way) and so is the
  // host, which is never told apart by case; the path keeps its own case, so
  // a credential for one path is never sent to another that differs only so.
  const byPrefix = new Map<string, Record<string, string>>();
  for (const [key, value] of Object.entries(settings)) {
    const at = key.lastIndexOf(":");
    const name = key.slice(at + 1).toLowerCase();
    if (at <= 0 || !key.startsWith("//") || !CREDENTIAL_KEYS.includes(name)) {
      continue;
    }
    const prefix = withSlash(withHostInLowerCase(key.slice(0, at)));
    byPrefix.set(prefix, { ...byPrefix.get(prefix), [name]: value });
  }
  return [...byPrefix]
    .filter(([prefix]) => spellings.some(address => address.startsWith(prefix)))
    .sort(([a], [b]) => b.length - a.length)
    .map(([, found]) => headerFrom(found))
    .find(header => header !== undefined);
}

/** A web address, as a dependency's archive may be given by. */
const WEB_ADDRESS = /^https?:/i;

/** The hosts of a registry on this machine, as an address spells them. */
const THIS_MACHINE = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether what is sent to `registry` can be read on the way: plain http to
 * another machine. A test registry on this machine is asked over http with
 * its credentials.
 */
function readableOnTheWay({ protocol, hostname }: URL): boolean {
  return protocol === "http:" && !THIS_MACHINE.has(hostname);
}

/** The registries the settings name on the host of `url`, whatever their scheme. */
function registriesOnHostOf(
  settings: Record<string, string>,
  url: URL
): string[] {
  return Object.entries(settings)
    .filter(([key]) => key === "registry" || key.endsWith(":registry"))
    .map(([, address]) => address)
    .filter(address => registryUrl(address)?.host === url.host);
}

/**
 * Whether credentials would travel over plain http to another machine where
 * `asked` is asked: those the address itself holds, or those the settings hold
 * for it or for one of `registries`.
 */
function credentialsInTheClear(
  settings: Record<string, string>,
  asked: string,
  registries: (url: URL) => string[] = () => []
): boolean {
  const url = registryUrl(asked);
  if (url === undefined || !readableOnTheWay(url)) return false;
  return (
    holdsCredentials(url) ||
    [asked, ...registries(url)].some(
      address => authorizationFor(settings, address) !== undefined
    )
  );
}

/**
 * The registry each package would be installed from, by the package
 * manager's settings (`RegistrySettingsFrom`), read with `fetch`.
 */
export function pluginRegistry(
  options: RegistrySettingsFrom & { fetch?: RegistryFetch } = {}
): PluginRegistry {
  const settings = registrySettings(options);
  const get: RegistryFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const request = (url: string) => {
    const authorization = authorizationFor(settings, url);
    return get(url, {
      // The whole document: the short one installers read leaves out the
      // `nextly` key and the keywords.
      headers: {
        accept: "application/json",
        ...(authorization === undefined ? {} : { authorization }),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  };
  /**
   * A package is judged by its own address on its registry, which the settings
   * may hold a credential for. An archive is by its web address, and by the
   * registries on its host: npm sends a registry's credentials to its host
   * where the settings hold none for the address.
   */
  const inTheClear = (source: string) =>
    WEB_ADDRESS.test(source)
      ? credentialsInTheClear(settings, source, url =>
          registriesOnHostOf(settings, url)
        )
      : credentialsInTheClear(
          settings,
          packageAddress(registryFor(settings, source), source)
        );
  return {
    addressOf: source =>
      shownRegistry(
        WEB_ADDRESS.test(source) ? source : registryFor(settings, source)
      ),
    inTheClear,
    async read(name) {
      try {
        // Refused rather than asked without the credentials: a registry that
        // wants them answers as if it had no such package.
        if (inTheClear(name)) return { kind: "not-https" };
        const address = registryFor(settings, name);
        const fault = registryAddressFault(address);
        if (fault !== undefined) return { kind: "unreachable", reason: fault };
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
      if (registryFor(settings, name) !== NPM_REGISTRY) return undefined;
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

/** Whether `version` is one, and nothing beside it: semver reads past a space around it. */
export const isVersion = (version: string): boolean =>
  !/\s/.test(version) && valid(version) !== null;

/** The versions `found` lists that are versions. */
const publishedVersions = (found: RegistryPackage): string[] =>
  Object.keys(found.versions).filter(isVersion);

/** An alias, which installs another package under a dependency's name: `npm:@acme/helper@^1`. */
const ALIAS = /^npm:((?:@[^/@]+\/)?[^/@]+)(?:@.*)?$/i;

/**
 * What the package manager asks for where a manifest names the dependency
 * `name` as `spec`: a package's name, `name` itself for a version, a range or
 * a tag and the other package for an alias; or the web address of an archive.
 * Undefined for a file, a folder or a repository, which no registry's
 * credentials go to: they hold a `:` or a `/` no version, range or tag has, or
 * name an archive.
 */
export function sourceAsked(name: string, spec: string): string | undefined {
  const given = spec.trim();
  const alias = ALIAS.exec(given)?.[1];
  if (alias !== undefined) return alias;
  if (WEB_ADDRESS.test(given)) return given;
  return /[:/\\]|\.(?:tgz|tar|tar\.gz)$/i.test(given) ? undefined : name;
}

/** The published versions of `found`, newest first. */
export function versionsNewestFirst(found: RegistryPackage): string[] {
  return publishedVersions(found).sort(rcompare);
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
  // A tag or a site can name anything: only a version the registry holds is one.
  const published = (version: string | undefined) =>
    version !== undefined &&
    isVersion(version) &&
    Object.hasOwn(found.versions, version)
      ? version
      : undefined;
  if (wanted !== undefined) {
    const tagged = found.tags[wanted];
    if (tagged !== undefined) return published(tagged);
    if (valid(wanted) !== null) return published(wanted);
    if (validRange(wanted) === null) return undefined;
    // semver's own range rule, as npm resolves one: a prerelease matches only
    // a range that names a prerelease of the same version.
    return maxSatisfying(publishedVersions(found), wanted) ?? undefined;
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
  // As for a range asked for: no prerelease unless the range names one.
  return maxSatisfying(publishedVersions(found), range) ?? undefined;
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
