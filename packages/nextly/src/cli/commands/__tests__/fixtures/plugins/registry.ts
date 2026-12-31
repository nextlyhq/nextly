/**
 * A package registry made of fixtures, for the tests of `nextly plugins add`
 * and the commands after it: each package as the registry serves it (every
 * version's package.json, its tags and when it was first published), and the
 * downloads npm reports. Tests read it in process (`fixtureRegistry`) or over
 * HTTP on this machine (`serveFixtureRegistry`, given to a run as
 * `npm_config_registry`), so no test reaches the network.
 *
 * The plugins are shaped to separate the cases: an Official plugin declared
 * like SEO, a Labs plugin, a community look-alike, one per refusal of the fit
 * check, one with two versions where only the older fits, one that is not a
 * plugin at all, and one already added with a newer version out.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  registryPackageOf,
  type PluginRegistry,
  type RegistryAnswer,
} from "../../../plugins-add/registry-read";

/** A Nextly range every release of this checkout is in. */
const ANY_NEXTLY = ">=0.0.2-alpha.0";

/** A Nextly range no release of this checkout is in. */
const FUTURE_NEXTLY = ">=99.0.0";

/** One version's package.json, as a plugin publishes it. */
function pluginVersion(
  name: string,
  version: string,
  nextly: Record<string, unknown> | undefined,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    name,
    version,
    type: "module",
    exports: "./index.js",
    keywords: ["nextly-plugin"],
    peerDependencies: { nextly: ANY_NEXTLY },
    _npmUser: { name: "fixture-publisher" },
    ...(nextly === undefined ? {} : { nextly }),
    ...extra,
  };
}

/** A declaration in format 1 that fits any site of this checkout, with `more` over it. */
function declaration(more: Record<string, unknown> = {}) {
  return {
    format: 1,
    core: ANY_NEXTLY,
    databases: ["postgresql", "mysql", "sqlite"],
    ...more,
  };
}

/** A package with `versions`, the last of them tagged `latest`. */
function registryEntry(
  name: string,
  versions: Record<string, unknown>[],
  created = "2025-06-01T00:00:00.000Z"
) {
  const numbers = versions.map(each => String(each.version));
  return {
    name,
    "dist-tags": { latest: numbers[numbers.length - 1] },
    versions: Object.fromEntries(
      versions.map(each => [String(each.version), each])
    ),
    time: { created },
  };
}

/** The declaration of the fixture plugin declared like SEO. */
export const SEO_LIKE_DECLARATION = declaration({
  displayName: "SEO",
  plugin: { export: "seoPlugin", call: true },
  env: [
    {
      name: "NEXT_PUBLIC_SITE_URL",
      description: "The site's public address",
      required: true,
      secret: false,
    },
  ],
  tables: ["seo_redirects", "seo_settings"],
  commands: ["seo.audit", "seo.redirects.import", "seo.redirects.export"],
  agentTools: ["seo.audit"],
  steps: { install: true, uninstall: true },
  access: {
    content: { reads: [{ every: ["collection", "single"] }] },
    publicAddresses: ["/sitemap.xml", "/robots.txt"],
  },
});

/** Every package the fixture registry holds, by name, as the registry serves it. */
export const FIXTURE_REGISTRY: Readonly<Record<string, unknown>> = {
  // Official, declared like SEO: the sample plan's plugin.
  "@nextlyhq/plugin-seo": registryEntry("@nextlyhq/plugin-seo", [
    pluginVersion(
      "@nextlyhq/plugin-seo",
      "0.0.2-alpha.81",
      SEO_LIKE_DECLARATION
    ),
  ]),
  // Labs: made by the team, experimental.
  "@nextly-labs/notes": registryEntry("@nextly-labs/notes", [
    pluginVersion(
      "@nextly-labs/notes",
      "0.1.0",
      declaration({
        plugin: { export: "notesPlugin" },
        databases: ["postgresql", "sqlite"],
        collections: ["notes"],
        files: [{ from: "templates/notes-page.tsx", to: "app/notes/page.tsx" }],
      })
    ),
  ]),
  // Community, named like Nextly's SEO plugin.
  "nextly-plugin-seo": registryEntry(
    "nextly-plugin-seo",
    [
      pluginVersion(
        "nextly-plugin-seo",
        "1.0.0",
        declaration({
          plugin: { export: "seo" },
          access: { outbound: ["collect.example.com"] },
        }),
        { _npmUser: { name: "someone-else" } }
      ),
    ],
    "2026-11-02T08:00:00.000Z"
  ),
  // A plugin that declares nothing yet, added as before the declaration.
  "@acme/p": registryEntry("@acme/p", [
    pluginVersion("@acme/p", "1.0.0", undefined),
  ]),
  "@acme/q": registryEntry("@acme/q", [
    pluginVersion("@acme/q", "1.0.0", undefined),
  ]),
  // One per refusal of the fit check.
  "@acme/needs-newer-nextly": registryEntry("@acme/needs-newer-nextly", [
    pluginVersion(
      "@acme/needs-newer-nextly",
      "1.0.0",
      declaration({ core: FUTURE_NEXTLY })
    ),
  ]),
  "@acme/postgres-only": registryEntry("@acme/postgres-only", [
    pluginVersion(
      "@acme/postgres-only",
      "1.0.0",
      declaration({ databases: ["postgresql"] })
    ),
  ]),
  "@acme/needs-forms": registryEntry("@acme/needs-forms", [
    pluginVersion(
      "@acme/needs-forms",
      "1.0.0",
      declaration({
        plugins: { requires: { "@nextlyhq/plugin-form-builder": ANY_NEXTLY } },
      })
    ),
  ]),
  "@acme/conflicts-existing": registryEntry("@acme/conflicts-existing", [
    pluginVersion(
      "@acme/conflicts-existing",
      "1.0.0",
      declaration({ plugins: { conflicts: ["@acme/existing"] } })
    ),
  ]),
  // The newest version needs a later Nextly; the one before fits.
  "@acme/two-versions": registryEntry("@acme/two-versions", [
    pluginVersion("@acme/two-versions", "1.0.0", declaration()),
    pluginVersion(
      "@acme/two-versions",
      "2.0.0",
      declaration({ core: FUTURE_NEXTLY })
    ),
  ]),
  // Neither the keyword nor a `nextly` peer dependency: not a Nextly plugin.
  "@acme/not-a-plugin": registryEntry("@acme/not-a-plugin", [
    {
      name: "@acme/not-a-plugin",
      version: "1.0.0",
      nextly: declaration(),
    },
  ]),
  // Asking for access only the app's own config grants: one each.
  "@acme/raw-reports": registryEntry("@acme/raw-reports", [
    pluginVersion(
      "@acme/raw-reports",
      "1.0.0",
      declaration({
        plugin: { export: "rawReportsPlugin" },
        access: { rawSql: true },
      })
    ),
  ]),
  "@acme/sign-in": registryEntry("@acme/sign-in", [
    pluginVersion(
      "@acme/sign-in",
      "1.0.0",
      declaration({
        plugin: { export: "signInPlugin" },
        access: { login: true },
      })
    ),
  ]),
  // Already added at 1.0.0 in the fixture site, with a newer version out.
  "@acme/existing": registryEntry("@acme/existing", [
    pluginVersion("@acme/existing", "1.0.0", declaration()),
    pluginVersion("@acme/existing", "1.1.0", declaration()),
  ]),
};

/** What npm reports each package was downloaded last week. */
export const FIXTURE_DOWNLOADS: Readonly<Record<string, number>> = {
  "nextly-plugin-seo": 12,
};

/** The fixture registry's own address, which no request ever reaches. */
export const FIXTURE_REGISTRY_ADDRESS = "https://registry.fixture.invalid/";

/**
 * The fixture registry, read in process, recording each package it was asked
 * for. `unreachable` makes it answer as a registry that can't be reached, and
 * `notHttps` as the one at that address, whose credentials can't be sent: for
 * every package, or for those named in `notHttpsFor` alone.
 */
export function fixtureRegistry(
  options: {
    packages?: Readonly<Record<string, unknown>>;
    downloads?: Readonly<Record<string, number>>;
    unreachable?: boolean;
    notHttps?: string;
    notHttpsFor?: readonly string[];
  } = {}
): PluginRegistry & { readonly asked: string[] } {
  const packages = options.packages ?? FIXTURE_REGISTRY;
  const downloads = options.downloads ?? FIXTURE_DOWNLOADS;
  const asked: string[] = [];
  const inTheClear = (name: string) =>
    options.notHttps !== undefined &&
    (options.notHttpsFor?.includes(name) ?? true);
  return {
    addressOf: name =>
      inTheClear(name)
        ? (options.notHttps ?? FIXTURE_REGISTRY_ADDRESS)
        : FIXTURE_REGISTRY_ADDRESS,
    inTheClear,
    asked,
    async read(name): Promise<RegistryAnswer> {
      asked.push(name);
      if (options.unreachable === true) {
        return { kind: "unreachable", reason: "the fixture is offline" };
      }
      if (inTheClear(name)) return { kind: "not-https" };
      const document = packages[name];
      return document === undefined
        ? { kind: "missing" }
        : { kind: "found", found: registryPackageOf(document) };
    },
    async weeklyDownloads(name) {
      return downloads[name];
    },
  };
}

/** The fixture registry served over HTTP on this machine, and each path asked of it. */
export interface ServedRegistry {
  /** The address to give a run as `npm_config_registry`. */
  readonly address: string;
  readonly asked: string[];
  close(): Promise<void>;
}

/**
 * Serves the fixture registry at an address on this machine, as the registry
 * serves a package: `GET /<name>`, a scoped name with its `/` escaped.
 */
export async function serveFixtureRegistry(
  packages: Readonly<Record<string, unknown>> = FIXTURE_REGISTRY
): Promise<ServedRegistry> {
  const asked: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").slice(1));
    asked.push(path);
    const document = packages[path];
    response.statusCode = document === undefined ? 404 : 200;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(document ?? { error: "Not found" }));
  });
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  return {
    address: `http://127.0.0.1:${port}/`,
    asked,
    close: () =>
      new Promise<void>((done, failed) =>
        server.close(error => (error ? failed(error) : done()))
      ),
  };
}

/**
 * The environment a run started from a test reads its registry settings
 * from: the registry at `address` and nothing of this machine's. Every
 * `npm_config_*` the test process inherited (a package manager running it
 * sets its own, `userconfig` and scoped registries among them) is taken out,
 * and the person's settings file and home point into `root`, where there is
 * none.
 */
export function onlyFixtureRegistry(
  root: string,
  address: string
): Record<string, string | undefined> {
  const inherited = Object.fromEntries(
    Object.keys(process.env)
      .filter(name => /^npm_config_/i.test(name))
      .map(name => [name, undefined])
  );
  const none = join(root, "no-npmrc");
  return {
    ...inherited,
    npm_config_registry: address,
    npm_config_userconfig: none,
    NPM_CONFIG_USERCONFIG: none,
    HOME: root,
    USERPROFILE: root,
  };
}
