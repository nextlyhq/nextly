import { describe, expect, it, vi } from "vitest";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SingleEntryService } from "../domains/singles/services/single-entry-service";
import { SingleRegistryService } from "../domains/singles/services/single-registry-service";
import type { Logger } from "../shared/types";
import { createPluginContext, PLUGIN_SERVICE_NAMES } from "./plugin-context";
import {
  type SerializedFieldConfig,
  toPluginSingleRecord,
  wrapSinglesForPlugin,
} from "./plugin-singles";

/**
 * The content service, for a test that only lists: asked for, it fails the
 * test, since a listing must never read a Single's content.
 */
const noRead = (): never => {
  throw new Error("a listing read a Single's content");
};

/**
 * A registry that records every method reached through it.
 *
 * A `vi.fn()` per method would only observe the methods the test remembered to
 * declare, and the property being checked is about the ones it did NOT — so the
 * double is a Proxy, and any access at all is recorded whether or not this file
 * knows the name.
 */
function recordingRegistry(): {
  registry: SingleRegistryService;
  touched: string[];
} {
  const touched: string[] = [];
  const registry = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        touched.push(prop);
        return vi.fn().mockResolvedValue({ data: [], total: 0 });
      },
    }
  ) as SingleRegistryService;
  return { registry, touched };
}

/** The hook registry shape `createPluginContext` requires. */
function hookRegistryDouble(): Parameters<typeof createPluginContext>[1] {
  return {
    register: vi.fn(),
    unregister: vi.fn(),
    registerBeforeOperation: vi.fn(),
    unregisterBeforeOperation: vi.fn(),
    registerInTransaction: vi.fn(),
    unregisterInTransaction: vi.fn(),
  } as unknown as Parameters<typeof createPluginContext>[1];
}

describe("wrapSinglesForPlugin", () => {
  it("forwards a list to the registry's listSingles", async () => {
    const listSingles = vi.fn().mockResolvedValue({ data: [], total: 0 });
    const registry = { listSingles } as unknown as SingleRegistryService;

    await wrapSinglesForPlugin(registry, noRead).list({ source: "code" });

    // The ARGUMENT is asserted, not just the call: a wrapper that dropped its
    // options would still be "called once" while silently listing everything.
    expect(listSingles).toHaveBeenCalledWith({ source: "code" });
  });

  it("reaches nothing on the registry except the listing", async () => {
    // The surface is public API, so what it does NOT expose is the load-bearing
    // part. The registry can register, lock and rewrite migration status; a
    // wrapper that handed the service through would publish all of that, and
    // the mistake would be invisible at the call site.
    const { registry, touched } = recordingRegistry();

    await wrapSinglesForPlugin(registry, noRead).list();

    expect(touched).toEqual(["listSingles"]);
  });

  it("exposes exactly its two methods, the listing and the content read", async () => {
    // Pairs with the test above, which watches what the wrapper REACHES. This
    // watches what a plugin can CALL — a method added here that forwards
    // nowhere would satisfy the other test and still widen the surface.
    const { registry } = recordingRegistry();

    const surface = wrapSinglesForPlugin(registry, noRead);

    expect(Object.keys(surface)).toEqual(["list", "get"]);
  });
});

describe("listing Singles creates nothing", () => {
  /**
   * An adapter that records every operation asked of it.
   *
   * The point of reaching past the wrapper to the real `SingleRegistryService`
   * is that the property being guarded lives THERE, not here. The wrapper tests
   * above show it calls `listSingles` and nothing else; they cannot show what
   * `listSingles` itself does, and that is where a lazy-materialise would be
   * added — by someone changing the registry for an unrelated reason, with no
   * idea a plugin surface depends on this read staying a read.
   */
  function recordingAdapter(): { adapter: DrizzleAdapter; ops: string[] } {
    const ops: string[] = [];
    const adapter = new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          return (...args: unknown[]) => {
            ops.push(prop);
            // Shapes the read path needs back. Anything else returns undefined,
            // which is fine: this test is about WHICH operations are issued.
            if (prop === "select") return Promise.resolve([]);
            if (prop === "selectOne") return Promise.resolve(null);
            if (prop === "tableExists") return Promise.resolve(true);
            void args;
            return Promise.resolve(undefined);
          };
        },
      }
    ) as DrizzleAdapter;
    return { adapter, ops };
  }

  const silentLogger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  } as unknown as Logger;

  it("issues only read operations against the database", async () => {
    // Listing must not bring Single content rows into existence. A read-shaped
    // call on the Single path is not free of side effects in general: the
    // readable half of the preview check creates a Single's row when absent, so
    // a plugin walking every Single would materialise every Single in the app
    // while appearing to work.
    const { adapter, ops } = recordingAdapter();
    const registry = new SingleRegistryService(adapter, silentLogger);

    await wrapSinglesForPlugin(registry, noRead).list();

    // Asserted against the whole class of write-shaped names rather than a list
    // of the ones that exist today, so an operation added later is caught by
    // this test rather than by whoever is debugging a site full of Singles
    // nobody created.
    // `transactionOpenInFlow` only asks whether the calling flow is inside a
    // transaction (the listing is read from the cache when it is not); it
    // opens nothing and writes nothing.
    const writes = ops.filter(
      op =>
        op !== "transactionOpenInFlow" &&
        /insert|update|delete|upsert|create|drop|alter|execute|transaction/i.test(
          op
        )
    );
    expect(writes).toEqual([]);
  });

  it("actually reached the database, so the assertion above is not vacuous", async () => {
    // The positive control. "No writes were issued" is satisfied perfectly by a
    // call that issued NOTHING — a registry that threw early, a double wired to
    // the wrong method, a listing short-circuited before it queried. Without
    // this, the test above passes against all three.
    const { adapter, ops } = recordingAdapter();
    const registry = new SingleRegistryService(adapter, silentLogger);

    await wrapSinglesForPlugin(registry, noRead).list();

    expect(ops).toContain("select");
  });
});

describe("the context's service names and the resolver that answers them", () => {
  it("names every service the context may ask for", () => {
    // Pinned exhaustively because this list is the contract BETWEEN the context
    // and whatever resolver is passed to it. A member added here without a
    // matching case stops the resolver compiling, which is the guard; this test
    // is what makes the list itself deliberate rather than incidental.
    expect([...PLUGIN_SERVICE_NAMES]).toEqual([
      "collectionService",
      "userService",
      "mediaService",
      "emailService",
      "versionsService",
      "singleRegistryService",
      "singleEntryService",
      "collectionRegistryService",
      "fieldGroupRegistryService",
      "db",
      "relations",
      "dialect",
      "logger",
      "config",
      "adapter",
      "jobRegistry",
      "jobsDatabase",
      "dataRuns",
      "dataRunKinds",
      "webhookFastDrainScheduler",
      "metaService",
    ]);
  });

  it("exposes singles by ACCESSING the property, not by listing keys", () => {
    // `ctx.services` members are getters, and `Object.keys` reports a getter
    // WITHOUT invoking it — so enumerating the object passes even when every
    // real read throws `Unknown service`. Only reading the property exercises
    // the resolver behind it.
    const asked: string[] = [];
    const registry = { listSingles: async () => ({ data: [], total: 0 }) };
    const getServiceFn = ((name: string) => {
      asked.push(name);
      if (name === "singleRegistryService") return registry;
      if (name === "config") return { plugins: [] };
      return {};
    }) as unknown as Parameters<typeof createPluginContext>[0];

    const ctx = createPluginContext(getServiceFn, hookRegistryDouble());

    // The ACCESS is the test. A getter wired to a name nothing provides throws
    // here and cannot throw during an enumeration.
    expect(typeof ctx.services.singles.list).toBe("function");
    expect(asked).toContain("singleRegistryService");
  });
});

describe("the published record says what the registry can actually return", () => {
  /**
   * A registry row as it really comes back: timestamps normalised to strings
   * and cast to `Date` by the deserializer, `admin` round-tripped through JSON
   * so its `preview.url` function is gone. Built to mirror the runtime value,
   * not the declared type — the gap between those two is the whole subject.
   */
  function rowAsStored() {
    return {
      id: "s1",
      slug: "homepage",
      label: "Homepage",
      tableName: "single_homepage",
      fields: [{ name: "content", type: "blocks" }],
      source: "code",
      // `normalizeDbTimestamp` returns `string | null`; the registry casts the
      // result to `Date` with `as unknown as Date`.
      createdAt: "2026-08-24T20:00:00.000Z",
      updatedAt: "2026-08-24T21:00:00.000Z",
      // Survived JSON, so `preview.url` — declared `(doc) => string | null` —
      // is not here any more.
      admin: { preview: {} },
      schemaHash: "hash-of-the-fields",
      schemaVersion: 1,
      status: false,
      localized: false,
      migrationStatus: "applied",
    };
  }

  async function listOne() {
    const registry = {
      listSingles: async () => ({ data: [rowAsStored()], total: 1 }),
    } as unknown as SingleRegistryService;
    const result = await wrapSinglesForPlugin(registry, noRead).list();
    return result.data[0]!;
  }

  it("does not carry timestamps, which the registry answers as strings typed `Date`", async () => {
    // `normalizeDbTimestamp`, which the registry uses, returns an ISO string,
    // and the registry casts it to `Date`, so a date method on it throws.
    const record = await listOne();

    expect(record).not.toHaveProperty("createdAt");
    expect(record).not.toHaveProperty("updatedAt");
  });

  it("does not carry `admin`, whose preview URL cannot survive storage", async () => {
    // `SinglePreviewConfig.url` is `(document) => string | null`. It is read
    // back through `JSON.parse`, so a plugin calling it gets a TypeError from a
    // member the type promised was callable. Absent beats present-and-broken.
    const record = await listOne();

    expect(record).not.toHaveProperty("admin");
  });

  it("publishes exactly the members it can honour", async () => {
    // Pinned exhaustively rather than per member. The projection copies from a
    // registry record that carries more than this surface can honour, so the
    // property worth holding is that a member cannot ENTER the published shape
    // without someone choosing it — which a per-member assertion cannot express.
    const record = await listOne();

    expect(Object.keys(record).sort()).toEqual([
      "description",
      "fields",
      "id",
      "label",
      "localized",
      "schemaHash",
      "slug",
      "source",
      "status",
    ]);
  });
});

describe("a Single with no description", () => {
  it("reports it absent rather than null", async () => {
    // `dynamic_singles.description` is nullable in all three dialects and the
    // registry's deserializer casts it to `string | undefined` without
    // checking, so `null` reaches here. A caller writing
    // `if (record.description !== undefined) record.description.trim()`
    // compiles against the published type and throws on that value.
    const registry = {
      listSingles: async () => ({
        data: [
          {
            id: "s1",
            slug: "homepage",
            label: "Homepage",
            fields: [],
            source: "code",
            description: null,
            createdAt: null,
            updatedAt: null,
          },
        ],
        total: 1,
      }),
    } as unknown as SingleRegistryService;

    const [record] = (await wrapSinglesForPlugin(registry, noRead).list()).data;

    expect(record!.description).toBeUndefined();
    // Asserted separately: `toBeUndefined` passes for a missing key AND for a
    // key holding undefined, and only one of those is what the type says.
    expect(record!.description).not.toBeNull();
  });
});

describe("a contributed field carrying its own `fields` option", () => {
  async function listFields(fields: unknown) {
    const registry = {
      listSingles: async () => ({
        data: [
          {
            id: "s1",
            slug: "homepage",
            label: "Homepage",
            fields,
            source: "code",
          },
        ],
        total: 1,
      }),
    } as unknown as SingleRegistryService;
    return (await wrapSinglesForPlugin(registry, noRead).list()).data[0]!
      .fields;
  }

  it("drops a non-array `fields` rather than publishing it as a list", async () => {
    // A contributed field type carries an index signature, so `fields` may hold
    // anything its plugin reads — here a record. Published under a member typed
    // as an array, a caller may legally `.map()` it and get a TypeError.
    const published = await listFields([
      { name: "chart", type: "acme/chart", fields: { series: "revenue" } },
    ]);

    expect(published[0]).not.toHaveProperty("fields");
    expect(published[0]!.name).toBe("chart");
  });

  it("drops an ARRAY `fields` on a type that is not a container", async () => {
    // The harder half: the value is an array, so an `Array.isArray` check alone
    // passes it through — and its entries are the plugin's own configuration,
    // not fields. The type is what decides, which is the rule
    // `fields-payload.ts` applies before walking nested fields.
    const published = await listFields([
      { name: "chart", type: "acme/chart", fields: [{ some: "config" }] },
    ]);

    expect(published[0]).not.toHaveProperty("fields");
  });

  it("keeps nested fields for a container type, recursively", async () => {
    // The positive control. Dropping `fields` everywhere would satisfy both
    // assertions above while making the surface useless for its first
    // consumer, which walks containers looking for a `blocks` field.
    const published = await listFields([
      {
        name: "section",
        type: "group",
        fields: [
          {
            name: "inner",
            type: "repeater",
            fields: [{ name: "body", type: "blocks" }],
          },
        ],
      },
    ]);

    expect(published[0]!.fields?.[0]?.fields?.[0]?.type).toBe("blocks");
  });

  it("drops a non-container's `fields` even when NESTED inside a container", async () => {
    // The recursion matters: a contributed type sitting inside a group would
    // otherwise be published with its private option intact, because only the
    // top level had been reduced.
    const published = await listFields([
      {
        name: "section",
        type: "group",
        fields: [{ name: "chart", type: "acme/chart", fields: { a: 1 } }],
      },
    ]);

    expect(published[0]!.fields?.[0]).not.toHaveProperty("fields");
  });
});

describe("what a listed field publishes", () => {
  async function listFirstField(field: Record<string, unknown>) {
    const registry = {
      listSingles: async () => ({
        data: [
          {
            id: "s1",
            slug: "homepage",
            label: "Homepage",
            fields: [field],
            source: "code",
          },
        ],
        total: 1,
      }),
    } as unknown as SingleRegistryService;
    return (await wrapSinglesForPlugin(registry, noRead).list()).data[0]!
      .fields[0]!;
  }

  it("carries only the declared members, not everything the registry stored", async () => {
    // `pluginOptions` is documented on `PluginFieldInput` as "Options belonging
    // to the field's own plugin type". Publishing it here hands one plugin's
    // configuration to a different one, and `admin` is more than this surface
    // declares. `required` and `localized` are details a collection's record
    // gives a field too, so they are published.
    const published = await listFirstField({
      name: "title",
      type: "text",
      required: true,
      admin: { description: "internal note" },
      pluginOptions: { apiKey: "private" },
    });

    expect(Object.keys(published).sort()).toEqual([
      "localized",
      "name",
      "required",
      "type",
    ]);
  });

  it("omits an absent name rather than writing the key as undefined", async () => {
    // A presentational field carries no name. `name: undefined` would satisfy
    // the optional type and still appear in `Object.keys` and in `"name" in
    // field`, so a caller enumerating members sees one that is not there.
    const published = await listFirstField({ type: "ui/divider" });

    expect("name" in published).toBe(false);
  });

  it("carries the declared members through a container's children too", async () => {
    // The positive control, and the recursion: a nested field is built by the
    // same function, so an implementation that allowlisted only the top level
    // would pass the first assertion and leak one level down.
    const published = await listFirstField({
      name: "section",
      type: "group",
      admin: { description: "outer" },
      fields: [{ name: "body", type: "blocks", pluginOptions: { secret: 1 } }],
    });

    expect(Object.keys(published).sort()).toEqual([
      "fields",
      "localized",
      "name",
      "type",
    ]);
    expect(Object.keys(published.fields![0]!).sort()).toEqual([
      "localized",
      "name",
      "type",
    ]);
  });
});

describe("pagination passes through to the registry", () => {
  it("forwards limit and offset and reports the registry's total", async () => {
    // The registry applies `limit` and `offset` in SQL and counts the whole
    // match. Anything this wrapper does to `data` afterwards happens on ONE
    // PAGE, so a filter here would shorten a page while later pages still held
    // rows, and a total recomputed from what survived would describe the page
    // rather than the result.
    const seen: unknown[] = [];
    const registry = {
      listSingles: async (options?: unknown) => {
        seen.push(options);
        return {
          data: [
            { id: "2", slug: "b", label: "B", fields: [], source: "code" },
          ],
          total: 7,
        };
      },
    } as unknown as SingleRegistryService;

    const result = await wrapSinglesForPlugin(registry, noRead).list({
      limit: 1,
      offset: 1,
    });

    expect(seen).toEqual([{ limit: 1, offset: 1 }]);
    // 7, not 1: the count of matching rows, which is what a caller pages on.
    expect(result.total).toBe(7);
    expect(result.data.map(r => r.slug)).toEqual(["b"]);
  });
});

describe("a listed Single's record beside a collection's", () => {
  // The same field definitions, as a collection's record gives them (its
  // stored `FieldDefinition`s, verbatim) and as a Single's record gives them.
  /** A field as a collection's record gives it: its stored definition. */
  interface StoredFieldDef {
    name: string;
    type: string;
    label?: string;
    required?: boolean;
    localized?: boolean;
    relationTo?: string | string[];
    fields?: StoredFieldDef[];
  }

  /** The details both records give a field, side by side. */
  const details = ({
    name,
    type,
    label,
    required,
    localized,
    relationTo,
  }: SerializedFieldConfig | StoredFieldDef) => ({
    name,
    type,
    label,
    required,
    localized,
    relationTo,
  });

  const FIELDS: StoredFieldDef[] = [
    {
      name: "title",
      type: "text",
      label: "Title",
      required: true,
      localized: true,
    },
    {
      name: "author",
      type: "relationship",
      label: "Author",
      relationTo: "users",
      localized: false,
    },
    {
      name: "gallery",
      type: "upload",
      relationTo: ["media", "documents"],
      localized: false,
    },
    {
      name: "section",
      type: "group",
      label: "Section",
      localized: false,
      fields: [
        {
          name: "caption",
          type: "text",
          label: "Caption",
          required: false,
          localized: true,
        },
      ],
    },
  ];

  function singleRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "s1",
      slug: "homepage",
      label: "Homepage",
      tableName: "single_homepage",
      fields: FIELDS,
      source: "code",
      schemaHash: "hash-of-the-fields",
      schemaVersion: 3,
      status: true,
      localized: true,
      ...overrides,
    } as unknown as Parameters<typeof toPluginSingleRecord>[0];
  }

  it("gives every field the details a collection's record gives it", () => {
    const record = toPluginSingleRecord(singleRow());

    const pairs: Array<[SerializedFieldConfig, StoredFieldDef]> = [];
    record.fields.forEach((field, index) => {
      const stored = FIELDS[index]!;
      pairs.push([field, stored]);
      (field.fields ?? []).forEach((child, childIndex) => {
        pairs.push([child, (stored.fields ?? [])[childIndex]!]);
      });
    });
    expect(pairs).toHaveLength(5);
    for (const [published, stored] of pairs) {
      expect(details(published), stored.name).toEqual(details(stored));
    }
  });

  it("carries the Single's own settings and its schema marker", () => {
    const record = toPluginSingleRecord(singleRow());

    expect(record.localized).toBe(true);
    expect(record.status).toBe(true);
    expect(record.schemaHash).toBe("hash-of-the-fields");
  });

  it("answers whether a field is translated as storage does, not as its flag happens to say", () => {
    const fields = [
      { name: "headline", type: "text" },
      { name: "count", type: "number" },
      { name: "secret", type: "password", localized: true },
      { name: "pinned", type: "text", localized: false },
    ];

    const translated = toPluginSingleRecord(
      singleRow({ fields, localized: true })
    ).fields.map(field => field.localized);
    const shared = toPluginSingleRecord(
      singleRow({ fields, localized: false })
    ).fields.map(field => field.localized);

    // A text field translates by default, a number does not, a password
    // never does, and an explicit flag is honoured.
    expect(translated).toEqual([true, false, false, false]);
    // On a Single that is not translated, nothing is.
    expect(shared).toEqual([false, false, false, false]);
  });
});

describe("reading a Single's content", () => {
  function contentService() {
    const get = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 200,
      data: { id: "s1", title: "Welcome" },
    });
    return { get, entries: () => ({ get }) as unknown as SingleEntryService };
  }
  const { registry } = recordingRegistry();

  it("reads through the Singles service as the caller named, and asks it to create nothing", async () => {
    const { get, entries } = contentService();

    const document = await wrapSinglesForPlugin(registry, entries).get(
      "homepage",
      { draft: true, status: "all", depth: 1 },
      { as: "system", locale: "fr" }
    );

    expect(document).toEqual({ id: "s1", title: "Welcome" });
    expect(get).toHaveBeenCalledTimes(1);
    const [slug, options] = get.mock.calls[0]!;
    expect(slug).toBe("homepage");
    expect(options).toMatchObject({
      overrideAccess: true,
      locale: "fr",
      createIfMissing: false,
      whenAbsent: "default",
      includeWorkingDraft: true,
      status: "all",
      depth: 1,
    });
    // The Single's read hooks are never waived for a plugin's read.
    expect(options).not.toHaveProperty("hookExemptRead");
  });

  it("reads as a visitor when it names nobody, and leaves the read's own defaults alone", async () => {
    const { get, entries } = contentService();

    await wrapSinglesForPlugin(registry, entries).get("homepage");

    const [, options] = get.mock.calls[0]!;
    expect(options).toMatchObject({
      overrideAccess: false,
      createIfMissing: false,
      whenAbsent: "default",
    });
    expect(options.user).toBeUndefined();
    expect(options).not.toHaveProperty("includeWorkingDraft");
    expect(options).not.toHaveProperty("status");
    expect(options).not.toHaveProperty("depth");
  });

  it("answers a refused read as the Singles service's refusal", async () => {
    const get = vi.fn().mockResolvedValue({
      success: false,
      statusCode: 403,
      message: "Forbidden",
    });
    const entries = () => ({ get }) as unknown as SingleEntryService;

    await expect(
      wrapSinglesForPlugin(registry, entries).get("homepage")
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("asks a listing-only context nothing of the content service", async () => {
    const entries = vi.fn(noRead);

    await wrapSinglesForPlugin(registry, entries).list();

    expect(entries).not.toHaveBeenCalled();
  });
});
