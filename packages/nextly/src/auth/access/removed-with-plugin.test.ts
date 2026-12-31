/**
 * A collection or Single whose plugin left the configuration, its data kept,
 * as the access decision reads and judges it: which entities are departed,
 * that only super-admin authority reads one, that a plugin added back is read
 * as any declared one is, and that no way in can judge a target it never
 * looked up.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  departedPluginOf,
  publishDeclaredEntities,
} from "../../domains/dynamic-collections/services/removed-from-code-writes";
import { makePrincipal } from "../../plugins/principals/principal";

import {
  keyActor,
  principalActor,
  systemActor,
  userActor,
  visitorActor,
  type PermissionGrant,
} from "./actor";
import { decide, targetRefusal, type JudgedTarget } from "./decide";
import { withDepartedPluginOfSlug } from "./removed-with-plugin";

const reads = (slug: string): PermissionGrant[] => [
  { slug: `read-${slug}`, action: "read", resource: slug },
];

/** A registry answering `rows` by slug, counting how often it is asked. */
function registry(rows: Record<string, string>) {
  const lookup = vi.fn((_kind: string, slug: string) =>
    Promise.resolve(slug in rows ? { slug, source: rows[slug] } : null)
  );
  return lookup;
}

afterEach(() => {
  publishDeclaredEntities(undefined);
});

describe("which entities a departed plugin left", () => {
  const rows = {
    orders: "plugin:@acme/shop",
    notes: "code",
    drafts: "builder",
  };

  it("names the plugin of an entity its plugin left, and reads the registry only for a slug not declared", async () => {
    publishDeclaredEntities({ collections: [{ slug: "posts" }] });
    const lookup = registry({ ...rows, posts: "code" });
    expect(await departedPluginOf("collection", "orders", { lookup })).toBe(
      "@acme/shop"
    );
    expect(await departedPluginOf("collection", "posts", { lookup })).toBe(
      null
    );
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("names none for an entity the app's own code stopped declaring, or a Schema Builder one", async () => {
    publishDeclaredEntities({ collections: [] });
    const lookup = registry(rows);
    expect(await departedPluginOf("collection", "notes", { lookup })).toBe(
      null
    );
    expect(await departedPluginOf("collection", "drafts", { lookup })).toBe(
      null
    );
  });

  it("names none while no configuration is published, and reads nothing", async () => {
    const lookup = registry(rows);
    expect(await departedPluginOf("collection", "orders", { lookup })).toBe(
      null
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it("names none once the plugin is added back and the configuration reloaded", async () => {
    publishDeclaredEntities({ collections: [] });
    const lookup = registry(rows);
    expect(await departedPluginOf("collection", "orders", { lookup })).toBe(
      "@acme/shop"
    );
    // The reload publishes the plugin's collection among those declared.
    publishDeclaredEntities({ collections: [{ slug: "orders" }] });
    expect(await departedPluginOf("collection", "orders", { lookup })).toBe(
      null
    );
  });
});

describe("a slug a collection and a Single share", () => {
  /** A registry answering each kind from its own rows. */
  const byKind =
    (rows: { collection?: string; single?: string }) =>
    (kind: string, slug: string) => {
      const source = rows[kind as "collection" | "single"];
      return Promise.resolve(source === undefined ? null : { slug, source });
    };

  it("judges a live collection as itself, whatever a departed Single of its slug", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const lookup = byKind({
      collection: "builder",
      single: "plugin:@acme/shop",
    });
    expect(
      await withDepartedPluginOfSlug("about", undefined, { lookup })
    ).toEqual({ kind: "collection", slug: "about", departedPlugin: null });
  });

  it("finds a departed Single where no collection holds the slug", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const lookup = byKind({ single: "plugin:@acme/shop" });
    expect(
      await withDepartedPluginOfSlug("about", undefined, { lookup })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: "@acme/shop" });
  });

  it("reads a departed Single for a read of a Single, though a live collection holds its slug", async () => {
    publishDeclaredEntities({ collections: [{ slug: "about" }], singles: [] });
    const lookup = byKind({ collection: "code", single: "plugin:@acme/shop" });
    const liveCollection = {
      kind: "collection" as const,
      slug: "about",
      access: { read: () => true },
    };
    expect(
      await withDepartedPluginOfSlug("about", liveCollection, {
        lookup,
        kind: "single",
        fallback: false,
      })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: "@acme/shop" });
  });

  it("reads a departed collection for a read of a collection, though a live Single holds its slug", async () => {
    publishDeclaredEntities({ collections: [], singles: [{ slug: "about" }] });
    const lookup = byKind({ collection: "plugin:@acme/shop", single: "code" });
    const liveSingle = {
      kind: "single" as const,
      slug: "about",
      access: { read: () => true },
    };
    expect(
      await withDepartedPluginOfSlug("about", liveSingle, {
        lookup,
        kind: "collection",
        fallback: false,
      })
    ).toEqual({
      kind: "collection",
      slug: "about",
      departedPlugin: "@acme/shop",
    });
  });

  it("judges the live entity of the other kind where the kind read did not depart", async () => {
    publishDeclaredEntities({ collections: [], singles: [{ slug: "about" }] });
    const lookup = byKind({ collection: "builder", single: "code" });
    const liveSingle = { kind: "single" as const, slug: "about" };
    expect(
      await withDepartedPluginOfSlug("about", liveSingle, {
        lookup,
        kind: "collection",
        fallback: false,
      })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: null });
  });

  it("judges the live entity registered under the slug where the asker cannot tell the kind", async () => {
    publishDeclaredEntities({ collections: [], singles: [{ slug: "about" }] });
    const lookup = byKind({ collection: "plugin:@acme/shop", single: "code" });
    const liveSingle = { kind: "single" as const, slug: "about" };
    expect(
      await withDepartedPluginOfSlug("about", liveSingle, { lookup })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: null });
  });

  it("finds a departed Single for a read of a collection the registry holds none of", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const lookup = byKind({ single: "plugin:@acme/shop" });
    expect(
      await withDepartedPluginOfSlug("about", undefined, {
        lookup,
        kind: "collection",
        fallback: false,
      })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: "@acme/shop" });
  });

  it("reads only the kind asked where the registry holds one of that kind", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const lookup = byKind({
      collection: "builder",
      single: "plugin:@acme/shop",
    });
    expect(
      await withDepartedPluginOfSlug("about", undefined, {
        lookup,
        kind: "collection",
        fallback: false,
      })
    ).toEqual({ kind: "collection", slug: "about", departedPlugin: null });
  });
});

describe("the decision about a departed plugin's entity", () => {
  const departed: JudgedTarget = {
    kind: "collection",
    slug: "orders",
    departedPlugin: "@acme/shop",
  };
  const kept: JudgedTarget = { ...departed, departedPlugin: null };
  const reader = userActor({
    userId: "u1",
    roles: ["editor"],
    permissions: reads("orders"),
  });

  it("refuses a role holding the read, a key, a visitor holding it and a plugin's person", async () => {
    const key = keyActor({
      keyId: "k1",
      userId: "u1",
      roles: [],
      permissions: reads("orders"),
      superAdmin: false,
    });
    const visitor = visitorActor(reads("orders"));
    const person = principalActor(makePrincipal("members:member", "m1", {}));
    for (const actor of [reader, key, visitor, person]) {
      expect(await decide(actor, "read", departed)).toEqual({
        allowed: false,
        reason: "removed-with-plugin",
      });
    }
  });

  it("lets super-admin authority and trusted server work read it", async () => {
    const admin = userActor({
      userId: "a1",
      roles: ["super-admin"],
      permissions: [],
    });
    expect(await decide(admin, "read", departed)).toEqual({ allowed: true });
    expect(await decide(systemActor(), "read", departed)).toEqual({
      allowed: true,
    });
    expect(targetRefusal(admin, departed)).toBeNull();
  });

  it("judges a role holding the read by its rules where the plugin is declared", async () => {
    expect(await decide(reader, "read", kept)).toEqual({ allowed: true });
  });
});

/** The product files under `src`, relative to it. */
function productFiles(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : productFiles(path, root);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [relative(root, path)]
      : [];
  });
}

describe("every way in looks a target up before it is judged", () => {
  const src = join(__dirname, "..", "..");
  const files = productFiles(src);

  it("reads the files it rules on", () => {
    // A scan that found nothing would pass whatever the files said.
    expect(files).toContain("auth/access/gate-adapters.ts");
    expect(files.length).toBeGreaterThan(500);
  });

  it("sets which plugin left a target only where the registry is read for it", () => {
    // `JudgedTarget` makes the lookup a type: a target never looked up does
    // not type-check where it is judged. A hand-written `departedPlugin` would
    // pass that check without the lookup, so it is written in two places only:
    // the lookup, and the declared rules that keep what the lookup read.
    const writers = files.filter(file =>
      /departedPlugin\s*:(?!\s*string)/.test(
        readFileSync(join(src, file), "utf8")
      )
    );
    expect(writers.sort()).toEqual([
      "auth/access/declared-rules.ts",
      "auth/access/removed-with-plugin.ts",
    ]);
  });

  it("lets only the route gate judge a slug without knowing its kind", () => {
    // The gate that judges the live entity registered under a slug, whatever
    // kind the asker reads, is the route's alone: any other asker reads one
    // kind, and judged that way would let a live entity of the other kind
    // stand in for a departed one.
    const askers = files.filter(file =>
      /\brouteEntityGateVerdict\b/.test(readFileSync(join(src, file), "utf8"))
    );
    expect(askers.sort()).toEqual([
      "auth/access/gate-adapters.ts",
      "auth/access/route-gate-adapters.ts",
    ]);
  });

  it("hands the entity reader the kind wherever the asker knows it", () => {
    // A caller that reads one kind and leaves it unsaid is judged as whatever
    // the slug names now: a live entity of the other kind holding the slug
    // would stand in for a departed one. Each of these knows the kind, and
    // says it. (The version-history methods and the trash know it too; they
    // are left as they are.)
    const SAYS_THE_KIND: Record<string, RegExp> = {
      "api/document-lock.ts":
        /entityReadFor\(\s*ref\.slug,\s*caller,\s*ref\.scopeKind,?\s*\)/,
      "api/subject-events.ts":
        /canReadEntity\(\s*subject\.slug,\s*readerOf\(caller\),\s*subject\.kind,?\s*\)/,
      "api/workflows.ts":
        /canReadEntity\(\s*scopeSlug,\s*readAccessCaller\([\s\S]*?\}\),\s*scopeKind,?\s*\)/,
      "plugins/plugin-versions.ts":
        /canReadEntity\(\s*ref\.scopeSlug,\s*readAccessCaller\(\{ user, authenticatedScope \}\),\s*ref\.scopeKind,?\s*\)/,
      "domains/email/sample-records.ts":
        /entityReadFor\(\s*reads\.collection,\s*caller\.readCaller,\s*"collection",?\s*\)/,
      "plugins/stored-fields.ts":
        /entityReadFor\(\s*document\.slug,\s*readAccessCaller\(identity\),\s*document\.kind,?\s*\)/,
    };
    const silent = Object.entries(SAYS_THE_KIND)
      .filter(
        ([file, call]) => !call.test(readFileSync(join(src, file), "utf8"))
      )
      .map(([file]) => file);
    expect(silent).toEqual([]);
  });

  it("asks a departed plugin's refusal wherever an answer is kept apart from the decision", () => {
    // A way in that keeps today's answer through a named deviation answers
    // without the decision, so it must ask the departed refusal first, or it
    // would pass a caller the decision refuses. The rest decide system
    // resources, which no plugin leaves behind.
    const SYSTEM_RESOURCES_ONLY = [
      "auth/access/system-resource-read.ts",
      "auth/resource-readable.ts",
      "services/collections/trust-bound.ts",
    ];
    const DEFINITIONS = [
      "auth/access/deviations.ts",
      "auth/access/rule-answer.ts",
    ];
    const deviating = files.filter(file =>
      /\bdeviate\(/.test(readFileSync(join(src, file), "utf8"))
    );
    expect(deviating).toEqual(
      expect.arrayContaining([...SYSTEM_RESOURCES_ONLY, ...DEFINITIONS])
    );
    const unasked = deviating
      .filter(
        f => !SYSTEM_RESOURCES_ONLY.includes(f) && !DEFINITIONS.includes(f)
      )
      .filter(
        f => !/\btargetRefusal\(/.test(readFileSync(join(src, f), "utf8"))
      );
    expect(unasked).toEqual([]);
  });
});
