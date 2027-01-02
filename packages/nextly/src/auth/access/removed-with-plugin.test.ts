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
  registryRowsInHand,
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
import {
  withDepartedPluginOfEitherKind,
  withDepartedPluginOfSlug,
} from "./removed-with-plugin";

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

  it("finds a departed Single behind a live collection, for an answer kept by slug", async () => {
    publishDeclaredEntities({ collections: [{ slug: "about" }], singles: [] });
    const lookup = byKind({ collection: "code", single: "plugin:@acme/shop" });
    const liveCollection = {
      kind: "collection" as const,
      slug: "about",
      access: { read: () => true },
    };
    expect(
      await withDepartedPluginOfEitherKind("about", liveCollection, { lookup })
    ).toEqual({ kind: "single", slug: "about", departedPlugin: "@acme/shop" });
  });

  it("judges the live entity where neither kind under the slug departed", async () => {
    publishDeclaredEntities({ collections: [{ slug: "about" }], singles: [] });
    const lookup = byKind({ collection: "code", single: "builder" });
    const liveCollection = {
      kind: "collection" as const,
      slug: "about",
      access: { read: () => true },
    };
    expect(
      await withDepartedPluginOfEitherKind("about", liveCollection, { lookup })
    ).toEqual({ ...liveCollection, departedPlugin: null });
  });
});

describe("registry rows a list already read", () => {
  it("answers a listed row's departure from the row, reading the registry for nothing", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const otherwise = vi.fn(() => Promise.resolve(null));
    const lookup = registryRowsInHand(
      "collection",
      [
        { slug: "orders", source: "plugin:@acme/shop" },
        { slug: "drafts", source: "builder" },
      ],
      otherwise
    );
    expect(await departedPluginOf("collection", "orders", { lookup })).toBe(
      "@acme/shop"
    );
    expect(await departedPluginOf("collection", "drafts", { lookup })).toBe(
      null
    );
    expect(otherwise).not.toHaveBeenCalled();
  });

  it("reads the registry for another kind, an unlisted slug, or a row without its source", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    const otherwise = vi.fn((_kind: string, slug: string) =>
      Promise.resolve({ slug, source: "plugin:@acme/shop" })
    );
    const lookup = registryRowsInHand(
      "collection",
      [{ slug: "orders", source: "builder" }, { slug: "notes" }],
      otherwise
    );
    expect(await departedPluginOf("single", "orders", { lookup })).toBe(
      "@acme/shop"
    );
    expect(await departedPluginOf("collection", "pages", { lookup })).toBe(
      "@acme/shop"
    );
    expect(await departedPluginOf("collection", "notes", { lookup })).toBe(
      "@acme/shop"
    );
    expect(otherwise).toHaveBeenCalledTimes(3);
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

/**
 * The top-level arguments of the call whose `(` ends just before `from`:
 * commas inside brackets, braces or parentheses belong to an inner one.
 */
function callArguments(text: string, from: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text.slice(from)) {
    if ("([{".includes(char)) depth += 1;
    if (")]}".includes(char)) {
      if (depth === 0) {
        if (current.trim() !== "") args.push(current.trim());
        return args;
      }
      depth -= 1;
    }
    if (char === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  return args;
}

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

  it("hands every entity reader call a kind, but those named", () => {
    // Every call of the entity reader, one entity or a batch, says the kind
    // it reads, one kind or each slug's own, so a departed plugin's entity is
    // never judged as a live one of the other kind holding its slug. The
    // version-history methods and the trash's restore know the kind too and
    // are left as they are.
    const LEFT_AS_THEY_ARE = [
      "dispatcher/handlers/versions-methods.ts:canReadEntity",
      "dispatcher/handlers/versions-methods.ts:canReadEntity",
      "dispatcher/handlers/versions-methods.ts:canReadEntity",
      "domains/trash/restore-addresses.ts:entityReadFor",
    ];
    const KIND_ARGUMENT: Record<string, number> = {
      canReadEntity: 3,
      entityReadFor: 3,
      readableEntities: 3,
      entityReadVerdicts: 3,
      readsEntity: 4,
    };
    const unsaid: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(src, file), "utf8");
      for (const [name, position] of Object.entries(KIND_ARGUMENT)) {
        const call = new RegExp(`(?<![\\w.])${name}\\(`, "g");
        for (const match of text.matchAll(call)) {
          const before = text.slice(Math.max(0, match.index - 16), match.index);
          if (/function\s*$/.test(before)) continue;
          const args = callArguments(text, match.index + match[0].length);
          if (args.length < position) unsaid.push(`${file}:${name}`);
        }
      }
    }
    expect(unsaid.sort()).toEqual([...LEFT_AS_THEY_ARE].sort());
  });

  it("reads a slug both kinds hold as both in every answer kept by slug alone", () => {
    // These answer once per slug for whichever kind holds it, so a departed
    // entity of either kind under a shared slug must keep the slug out rather
    // than read as its live namesake.
    const READS_SHARED_AS_BOTH: Record<string, RegExp> = {
      "dispatcher/handlers/user-dispatcher.ts":
        /kindsReadOf\(snapshot\)[\s\S]*readableEntities\(\s*\[slug\],\s*caller,\s*kindRead,?\s*\)/,
      "auth/readable-content.ts": /kindsReadOf\(snapshot\)/,
      "services/dashboard/resolve-readable-resources.ts":
        /readableEntities\(\s*content,\s*access,\s*kindsReadOf\(snapshot\),?\s*\)/,
      "domains/versions/versions-widget-source.ts": /kindsReadOf\(scope\)/,
      "domains/audit/activity-log-access.ts":
        /entityVerdicts\(\s*asked,\s*viewer\.caller,\s*kindsReadOf\(viewer\.documents\),?\s*\)/,
      "domains/workflows/readable-attached.ts":
        /readableEntities\(\s*attached,\s*caller,\s*await attachedKinds\(\),?\s*\)/,
    };
    const unsaid = Object.entries(READS_SHARED_AS_BOTH)
      .filter(
        ([file, call]) => !call.test(readFileSync(join(src, file), "utf8"))
      )
      .map(([file]) => file);
    expect(unsaid).toEqual([]);
  });

  it("counts a call's arguments past nested calls and literals", () => {
    // The positive control for the scan above: a call whose kind is the
    // third argument counts three, past a nested call and an object.
    const text = `readableEntities([a, b], readAccessCaller({ user, x: f(1, 2) }), kinds)`;
    expect(callArguments(text, "readableEntities(".length)).toHaveLength(3);
    expect(callArguments("canReadEntity(slug, caller)", 14)).toHaveLength(2);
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
