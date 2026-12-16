/**
 * The order the entries' claims take their steps in, with the store and the
 * instance stubbed, for what a real instance cannot show without racing two
 * transactions: a save in a collection not declared in code reads its
 * template on the save's own transaction, holding the template's row before
 * it takes the collection's lock, the order a template's own write takes
 * them in, and reads it again under the lock when there was none, so a
 * template published or created meanwhile either is seen by the save or sees
 * the entry in its own walk. An entry with no slug in a collection with no
 * template takes no lock at all, and no save asks the registry.
 *
 * And, over a claim store kept in memory, which entries hold an address as
 * their collection's template and their own designs are published,
 * unpublished and deleted: an entry is served while it is published and
 * either is, and only where its collection still has an address and may
 * still have a template; and a template unpublished over many own designs
 * reads their entries in batches.
 *
 * What the claims do once taken is proved against a real instance on every
 * dialect by `__tests__/template-addresses-runtime.integration.test.ts` and
 * `__tests__/entry-designs.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { claimKey, collectionLockKey, servedAddress } from "./claim-key";
import { storedKey, type Claims } from "./claim-store";
import {
  registerEntryAddressClaims,
  type EntryClaimsDeps,
  type ServingTemplate,
} from "./entry-claims-hook";

type Handler = (write: Record<string, unknown>) => Promise<void>;

/** A claim the store holds for an entry of a collection since renamed away. */
const GONE_CLAIM = {
  id: "c1",
  claimKey: "k1",
  kind: "address",
  locale: "en",
  path: "/gone/launch",
  holderCollection: "gone",
  holderId: "e9",
};

/**
 * Every step taken, in order: a lock row written, a template read, a claim
 * deleted.
 */
function harness(options: {
  mayHaveTemplate: boolean;
  template?: { published: boolean; address: readonly string[] | null };
  /**
   * The template each read answers with, in order, in place of `template`:
   * a template created or published between the save's first read and its
   * second appears only on the second.
   */
  reads?: readonly ({
    published: boolean;
    address: readonly string[] | null;
  } | null)[];
  /** The claims collection, in place of the one stubbed here. */
  claims?: Claims;
}) {
  const steps: string[] = [];
  // The transaction each lifecycle read was asked on.
  const lifecycleReads: { collection: string; tx: unknown }[] = [];
  let read = 0;
  // The claims the store holds: one for an entry of a collection renamed away.
  const storedClaims = (read: {
    where?: Record<string, { equals?: unknown }>;
  }) =>
    read.where?.holderCollection?.equals === "gone"
      ? { data: [GONE_CLAIM], pagination: { total: 1 } }
      : { data: [], pagination: { total: 0 } };
  const lockKey = storedKey(collectionLockKey("events"));
  const stubbed = {
    slug: "address-claims",
    // A dialect that holds locks, so taking one is a write the stub sees.
    dialect: "postgresql",
    services: {
      ownCollections: {
        listEntries: async (
          _slug: string,
          read: { where?: Record<string, { equals?: unknown }> }
        ) => storedClaims(read),
        // The store reads its claims on the save's transaction.
        listEntriesInTransaction: async (
          _tx: unknown,
          _slug: string,
          read: { where?: Record<string, { equals?: unknown }> }
        ) => storedClaims(read),
      },
      collections: {
        createEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          data: Record<string, unknown>
        ) => {
          if (data.claimKey === lockKey) steps.push("lock events");
          // An address claimed for an entry, so a test sees what the save
          // took, not only the reads it made.
          else if (data.kind === "address") steps.push(`claim ${data.path}`);
          return { id: "lock-1", ...data };
        },
        updateEntryInTransaction: async () => ({ item: {} }),
        deleteEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          id: string
        ) => {
          steps.push(`delete ${id}`);
          return {};
        },
      },
    },
  } as unknown as Claims;
  const deps: EntryClaimsDeps = {
    claims: options.claims ?? stubbed,
    addresses: new Map(),
    templates: "templates",
    picks: "template-picks",
    locales: () => ["en"],
    templateOf: async (collection, tx) => {
      // Read on the save's transaction, never through the pool.
      steps.push(
        `read template of ${collection}${tx === undefined ? " (pool)" : ""}`
      );
      const answer =
        options.reads === undefined
          ? (options.template ?? null)
          : (options.reads[read] ?? null);
      read += 1;
      return answer;
    },
    publishedOwnDesign: async () => null,
    publishedDesigns: async () => new Map(),
    publishedPick: async () => null,
    publishedPicks: async () => new Map(),
    pickersOf: async () => [],
    templatePaginates: async () => false,
    entriesWithIds: async (_collection, _ids, tx) => {
      if (tx === undefined) throw new Error("entries read off the write");
      return [];
    },
    storedAddresses: async () => new Map(),
    neverServed: collection => collection === "pages",
    mayHaveTemplate: async collection => {
      steps.push(`ask whether ${collection} may have a template`);
      return options.mayHaveTemplate;
    },
    storedAddressProblem: () => null,
    lifecycle: async (collection, tx) => {
      lifecycleReads.push({ collection, tx });
      return true;
    },
    pages: "pages",
    pagesBackfilled: () => true,
    pagesWithSlugs: async () => [],
    publishedPagesOn: async function* () {},
    publishedEntries: async () => [],
    describe: () => async holder => holder.id,
  };
  const handlers = new Map<string, Handler>();
  registerEntryAddressClaims(
    {
      onInTransaction: (collection, handler) => {
        handlers.set(collection, handler as unknown as Handler);
      },
    },
    deps
  );
  // The transaction every write below runs in, so a read can be told
  // apart as one made on it.
  const transaction = {};
  const save = (
    collection: string,
    data: Record<string, unknown> = {
      id: "e1",
      slug: "launch",
      status: "published",
    }
  ) =>
    handlers.get("*")?.({
      collection,
      operation: "update",
      id: "e1",
      data,
      transaction,
    });
  const writeTemplate = (write: Record<string, unknown>) =>
    handlers.get("templates")?.({ transaction, ...write });
  return { steps, lifecycleReads, transaction, save, writeTemplate };
}

describe("an entry's save in a collection not given an address in code", () => {
  it("reads the template on the save's transaction, then takes the collection's lock, and reads it again when there was none", async () => {
    const { steps, save } = harness({ mayHaveTemplate: true });
    await save("events");
    expect(steps).toEqual([
      "read template of events",
      "lock events",
      "read template of events",
    ]);
  });

  it("claims the entry's address from a template that appears only on the read under the lock", async () => {
    const { steps, save } = harness({
      mayHaveTemplate: true,
      reads: [null, { published: true, address: ["events"] }],
    });
    await save("events");
    expect(steps).toEqual([
      "read template of events",
      "lock events",
      "read template of events",
      "claim /events/launch",
    ]);
  });

  it("asks whether the collection has a Draft/Published lifecycle on the save's transaction", async () => {
    const { steps, lifecycleReads, transaction, save } = harness({
      mayHaveTemplate: true,
      template: { published: true, address: ["events"] },
    });
    await save("events");
    expect(steps).toContain("claim /events/launch");
    expect(lifecycleReads).toEqual([{ collection: "events", tx: transaction }]);
  });

  it("holds an existing template's row before the collection's lock, as a template's own write does", async () => {
    const { steps, save } = harness({
      mayHaveTemplate: true,
      template: { published: false, address: ["events"] },
    });
    await save("events");
    expect(steps).toEqual(["read template of events", "lock events"]);
  });

  it("takes no lock for an entry with no slug in a collection with no template", async () => {
    const { steps, save } = harness({ mayHaveTemplate: true });
    await save("users", { id: "u1", email: "a@example.com" });
    expect(steps).toEqual(["read template of users"]);
  });

  it("gives addresses up, asking the registry nothing, where entries lost their slug", async () => {
    const { steps, save } = harness({
      mayHaveTemplate: false,
      template: { published: true, address: ["events"] },
    });
    await save("events", { id: "e1", title: "No slug", status: "published" });
    expect(steps).toEqual(["read template of events", "lock events"]);
  });

  it("leaves the page builder's own collections alone", async () => {
    const { steps, save } = harness({ mayHaveTemplate: true });
    await save("pages");
    expect(steps).toEqual([]);
  });
});

describe("a template pointed at another collection", () => {
  it("gives up every address the old collection's entries hold", async () => {
    const { steps, writeTemplate } = harness({ mayHaveTemplate: true });
    await writeTemplate({
      operation: "update",
      id: "t1",
      originalData: {
        id: "t1",
        collection: "gone",
        status: "published",
        address: "/gone",
      },
      data: { id: "t1", collection: "events", status: "draft", address: null },
    });
    expect(steps).toContain("delete c1");
  });
});

/**
 * A MySQL claims collection holding an address for each of `collection`'s
 * entries `ids`, at `/<collection>/<id>`. A read holding nothing leaves out
 * the claims of the entries `unseen` names, as a snapshot taken before they
 * were committed would; a locking read returns them.
 */
function snapshotClaims(
  collection: string,
  ids: readonly string[],
  unseen: readonly string[]
) {
  const rows: Record<string, unknown>[] = ids.map(id => {
    const path = `/${collection}/${id}`;
    const address = servedAddress("en", path);
    if (address === null) throw new Error(`no address at ${path}`);
    return {
      id: `claim-${id}`,
      claimKey: storedKey(claimKey("address", address)),
      kind: "address",
      locale: "en",
      path,
      holderCollection: collection,
      holderId: id,
      space: null,
      blockedBy: null,
    };
  });
  let made = 0;
  type Read = {
    where?: Record<string, { equals?: unknown; in?: readonly unknown[] }>;
    pagination: { limit: number; page?: number };
  };
  const read = (options: Read, lock: string) => {
    const found = rows.filter(
      row =>
        !(lock === "none" && unseen.includes(String(row.holderId))) &&
        Object.entries(options.where ?? {}).every(([field, test]) =>
          test.in !== undefined
            ? test.in.includes(row[field])
            : test.equals === undefined || row[field] === test.equals
        )
    );
    const { limit, page = 1 } = options.pagination;
    return {
      data: found.slice((page - 1) * limit, page * limit),
      pagination: { total: found.length },
    };
  };
  const claims = {
    slug: "address-claims",
    dialect: "mysql",
    services: {
      ownCollections: {
        listEntries: async (_slug: string, options: Read) =>
          read(options, "none"),
        listEntriesInTransaction: async (
          _tx: unknown,
          _slug: string,
          options: Read,
          { lock }: { lock: string }
        ) => read(options, lock),
      },
      collections: {
        // Only lock rows are created here: nothing is served.
        createEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          data: Record<string, unknown>
        ) => {
          made += 1;
          const row = { id: `lock-${made}`, ...data };
          rows.push(row);
          return row;
        },
        updateEntryInTransaction: async () => ({ item: {} }),
        deleteEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          id: string
        ) => {
          const index = rows.findIndex(row => row.id === id);
          if (index >= 0) rows.splice(index, 1);
          return {};
        },
      },
    },
  } as unknown as Claims;
  /** The entries still holding an address, by id. */
  const holding = () =>
    rows
      .filter(row => row.kind === "address")
      .map(row => String(row.holderId))
      .sort();
  return { claims, holding };
}

/** A template moved from `gone` to `events`, leaving `gone` with no address. */
const MOVED_AWAY = {
  operation: "update",
  id: "t1",
  originalData: {
    id: "t1",
    collection: "gone",
    status: "published",
    address: "/gone",
  },
  data: { id: "t1", collection: "events", status: "draft", address: null },
};

/** `events`' template unpublished, its address kept. */
const UNPUBLISHED = {
  operation: "update",
  id: "t1",
  originalData: {
    id: "t1",
    collection: "events",
    status: "published",
    address: "/events",
  },
  data: {
    id: "t1",
    collection: "events",
    status: "draft",
    address: "/events",
  },
};

describe("a template's write that leaves a collection's entries unserved", () => {
  it("gives up every address its entries hold when both reads of them agree", async () => {
    const { claims, holding } = snapshotClaims("gone", ["e8", "e9"], []);
    const { writeTemplate } = harness({ mayHaveTemplate: true, claims });
    await writeTemplate(MOVED_AWAY);
    expect(holding()).toEqual([]);
  });

  it("is refused, when its read of the holders missed one, rather than leaving it served", async () => {
    const { claims, holding } = snapshotClaims("gone", ["e8", "e9"], ["e8"]);
    const { writeTemplate } = harness({ mayHaveTemplate: true, claims });
    const written = writeTemplate(MOVED_AWAY);
    await expect(written).rejects.toMatchObject({
      logContext: { reason: "address-holders-read-raced", holder: "gone/e8" },
    });
    const error: unknown = await written?.catch((caught: unknown) => caught);
    expect(NextlyError.isCode(error, "CONFLICT")).toBe(true);
    // The entry the first read saw was released before the check; the write
    // fails, so its transaction keeps neither.
    expect(holding()).toEqual(["e8"]);
  });

  it("gives up the addresses of entries with no published own design when it unpublishes", async () => {
    const { claims, holding } = snapshotClaims("events", ["e8", "e9"], []);
    const { writeTemplate } = harness({
      mayHaveTemplate: true,
      template: { published: false, address: ["events"] },
      claims,
    });
    await writeTemplate(UNPUBLISHED);
    expect(holding()).toEqual([]);
  });

  it("is refused, when it unpublishes and its read of the holders missed one", async () => {
    const { claims, holding } = snapshotClaims("events", ["e8", "e9"], ["e8"]);
    const { writeTemplate } = harness({
      mayHaveTemplate: true,
      template: { published: false, address: ["events"] },
      claims,
    });
    const written = writeTemplate(UNPUBLISHED);
    await expect(written).rejects.toMatchObject({
      logContext: {
        reason: "address-holders-read-raced",
        holder: "events/e8",
      },
    });
    expect(holding()).toEqual(["e8"]);
  });
});

describe("a template's publish", () => {
  it("asks whether its collection has a Draft/Published lifecycle on the publish's transaction", async () => {
    const { lifecycleReads, transaction, writeTemplate } = harness({
      mayHaveTemplate: true,
    });
    await writeTemplate({
      operation: "update",
      id: "t1",
      originalData: {
        id: "t1",
        collection: "events",
        status: "draft",
        address: "/events",
      },
      data: {
        id: "t1",
        collection: "events",
        status: "published",
        address: "/events",
      },
    });
    expect(lifecycleReads).toEqual([{ collection: "events", tx: transaction }]);
  });
});

type Row = Record<string, unknown>;

/** A design document holding one list of posts, split into pages. */
const PAGED = {
  formatVersion: 1,
  kind: "template",
  nodes: [
    {
      id: "list",
      type: "core/collection-loop",
      version: 1,
      props: { collection: "posts", limit: 10, paginate: true },
      slots: { children: [], empty: [] },
    },
  ],
};

/** A design document splitting no list into pages. */
const PLAIN = { formatVersion: 1, kind: "template", nodes: [] };

/** A read of the store's rows: each field equal to, or among, the values. */
type Where = Record<string, { equals?: unknown; in?: readonly unknown[] }>;

/**
 * A claim store kept in memory, read and written as the real one is, on a
 * dialect that takes no lock rows, so every row in it is a claim or a wait.
 */
function memoryClaims() {
  const rows: Row[] = [];
  let made = 0;
  const read = (
    pagination: { limit: number; page?: number },
    where: Where = {}
  ) => {
    const found = rows.filter(row =>
      Object.entries(where).every(([field, test]) =>
        test.in !== undefined
          ? test.in.includes(row[field])
          : test.equals === undefined || row[field] === test.equals
      )
    );
    const from = ((pagination.page ?? 1) - 1) * pagination.limit;
    return {
      data: found.slice(from, from + pagination.limit),
      pagination: { total: found.length },
    };
  };
  type Read = {
    where?: Where;
    pagination: { limit: number; page?: number };
  };
  const claims = {
    slug: "address-claims",
    dialect: "sqlite",
    services: {
      ownCollections: {
        listEntries: async (_slug: string, options: Read) =>
          read(options.pagination, options.where),
        listEntriesInTransaction: async (
          _tx: unknown,
          _slug: string,
          options: Read
        ) => read(options.pagination, options.where),
      },
      collections: {
        createEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          data: Row
        ) => {
          made += 1;
          const row = { id: `c${made}`, ...data };
          rows.push(row);
          return row;
        },
        updateEntryInTransaction: async () => ({ item: {} }),
        deleteEntryInTransaction: async (
          _tx: unknown,
          _slug: string,
          id: string
        ) => {
          const at = rows.findIndex(row => row.id === id);
          if (at >= 0) rows.splice(at, 1);
          return {};
        },
      },
    },
  } as unknown as Claims;
  /** Every address held and waited for: its kind, path and holder, sorted. */
  const held = () =>
    rows
      .map(
        row =>
          `${String(row.kind)} ${String(row.path)} ${String(row.holderCollection)}:${String(row.holderId)}`
      )
      .sort();
  return { claims, held };
}

/**
 * One collection's entries, its template and its entries' own designs, with
 * the hooks registered over a store in memory. `declared` gives the
 * collection `posts` the address `/blog` in code; otherwise it is `events`,
 * created at runtime and served at `/events`, stored on its template. Each
 * write runs its hook first, then stands as committed, as a write does.
 */
function designHarness(options: {
  declared: boolean;
  templatePublished?: boolean;
  /** Whether the collection's template splits a list into pages. */
  templatePaged?: boolean;
  /**
   * Published pages the start-up pass has not claimed yet, by id and slug,
   * each served at its slug's path; given, the pass is still running.
   */
  unclaimedPages?: Readonly<Record<string, string>>;
}) {
  /** The ids each read of entries by id asked for, in order. */
  const entryReads: string[][] = [];
  /** The transaction each read of every published page was made on. */
  const pageReads: unknown[] = [];
  /** How many times any page's addresses were read, by whatever read them. */
  let addressReads = 0;
  const unclaimed = Object.entries(options.unclaimedPages ?? {}).map(
    ([id, slug]) => {
      const at = servedAddress("en", `/${slug}`);
      if (at === null) throw new Error(`no address at ${slug}`);
      const addresses = [at];
      return {
        id,
        slug,
        spaces: [],
        get addresses() {
          addressReads += 1;
          return addresses;
        },
      };
    }
  );
  const { claims, held } = memoryClaims();
  const collection = options.declared ? "posts" : "events";
  const stored = options.declared ? null : "/events";
  const state = {
    template: {
      published: options.templatePublished ?? true,
      address: options.declared ? null : ["events"],
    } as ServingTemplate | null,
    templatePaged: options.templatePaged ?? false,
    entries: new Map<string, Row>(),
    designs: new Map<string, { published: boolean; paged: boolean }>(),
    /** Each alternate, by id: whether it is published and pages a list. */
    alternates: new Map<string, { published: boolean; paged: boolean }>(),
    /** Which alternate each entry picked, by entry id. */
    picks: new Map<string, string>(),
    // Whether the collection may still have a template: false once it is
    // made localized, or loses its `slug` field.
    eligible: true,
  };
  const ours = (asked: string) => asked === collection;
  /** Each entry the claims read a pick of one at a time, in order. */
  const pickReads: string[] = [];
  /** The published alternate entry `id` picked, as the claims read it. */
  const pickedDesign = (id: string) => {
    const picked = state.picks.get(id);
    const alternate =
      picked === undefined ? undefined : state.alternates.get(picked);
    return alternate?.published === true
      ? { paginates: alternate.paged }
      : null;
  };
  const deps: EntryClaimsDeps = {
    claims,
    addresses: options.declared ? new Map([["posts", ["blog"]]]) : new Map(),
    templates: "templates",
    picks: "template-picks",
    locales: () => ["en"],
    templateOf: async asked => (ours(asked) ? state.template : null),
    publishedOwnDesign: async (asked, id, tx) => {
      // Asked inside a write, so always on its transaction.
      if (tx === undefined) throw new Error("design read off the write");
      const design = ours(asked) ? state.designs.get(id) : undefined;
      return design?.published === true ? { paginates: design.paged } : null;
    },
    publishedDesigns: async (asked, tx) => {
      if (tx === undefined) throw new Error("designs read off the write");
      return new Map(
        ours(asked)
          ? [...state.designs]
              .filter(([, design]) => design.published)
              .map(([id, design]) => [id, { paginates: design.paged }])
          : []
      );
    },
    publishedPick: async (asked, id, tx) => {
      if (tx === undefined) throw new Error("pick read off the write");
      pickReads.push(id);
      return ours(asked) ? pickedDesign(id) : null;
    },
    publishedPicks: async (asked, tx) => {
      if (tx === undefined) throw new Error("picks read off the write");
      return new Map(
        ours(asked)
          ? [...state.picks.keys()].flatMap(id => {
              const picked = pickedDesign(id);
              return picked === null ? [] : [[id, picked] as const];
            })
          : []
      );
    },
    pickersOf: async (asked, template, tx) => {
      if (tx === undefined) throw new Error("picks read off the write");
      return ours(asked)
        ? [...state.picks].flatMap(([id, picked]) =>
            picked === template ? [id] : []
          )
        : [];
    },
    templatePaginates: async (asked, tx) => {
      if (tx === undefined) throw new Error("template read off the write");
      return (
        ours(asked) && state.template?.published === true && state.templatePaged
      );
    },
    entriesWithIds: async (asked, ids, tx) => {
      // Asked inside a write, so always on its transaction.
      if (tx === undefined) throw new Error("entries read off the write");
      entryReads.push([...ids]);
      return ours(asked)
        ? ids.flatMap(id => {
            const row = state.entries.get(id);
            return row === undefined ? [] : [row];
          })
        : [];
    },
    storedAddresses: async () =>
      stored === null ? new Map() : new Map([[collection, ["events"]]]),
    neverServed: asked => asked === "pages",
    mayHaveTemplate: async (_asked, tx) => {
      // Asked inside a write, so always on its transaction.
      if (tx === undefined) throw new Error("registry read off the write");
      return state.eligible;
    },
    storedAddressProblem: () => null,
    lifecycle: async (_asked, tx) => {
      // Every write here runs on a transaction, and every lifecycle read
      // is asked on it.
      if (tx === undefined) throw new Error("lifecycle read off the write");
      return true;
    },
    pages: "pages",
    pagesBackfilled: () => options.unclaimedPages === undefined,
    // Found by slug, as the real read finds them, on the write's transaction.
    pagesWithSlugs: async (slugs, tx) => {
      if (tx === undefined) throw new Error("pages read off the write");
      return unclaimed.filter(page => slugs.includes(page.slug));
    },
    publishedPagesOn: async function* (tx) {
      // Asked inside a write, so always on its transaction.
      if (tx === undefined) throw new Error("pages read off the write");
      pageReads.push(tx);
      yield unclaimed;
    },
    publishedEntries: async (asked, page, size, tx, lifecycle) => {
      // Read on the write's transaction, so a write holding the pool's last
      // connection never waits for a second one; and filtered by the
      // lifecycle the hook read on it.
      if (tx === undefined) throw new Error("entries read off the write");
      if (!lifecycle) throw new Error("lifecycle not handed to the read");
      return ours(asked)
        ? [...state.entries.values()]
            .filter(row => row.status === "published")
            .slice((page - 1) * size, page * size)
        : [];
    },
    describe: () => async holder => holder.id,
  };
  const handlers = new Map<string, Handler>();
  registerEntryAddressClaims(
    {
      onInTransaction: (slug, handler) => {
        handlers.set(slug, handler as unknown as Handler);
      },
    },
    deps
  );
  const run = async (slug: string, write: Row) => {
    const handler = handlers.get(slug);
    if (handler === undefined) throw new Error(`no hook on ${slug}`);
    await handler({ transaction: {}, ...write });
  };
  /** The words a refused entry's save gives. */
  const refusal = (save: Promise<unknown>) =>
    save.then(
      () => "no refusal",
      (error: unknown) =>
        String(
          (error as { publicMessage?: unknown }).publicMessage ??
            (error as Error).message
        )
    );
  const entryHook = options.declared ? collection : "*";
  const templateRow = (status: string, paged = state.templatePaged) => ({
    id: "t1",
    title: "Template",
    collection,
    status,
    address: stored,
    content: paged ? PAGED : PLAIN,
  });
  const templateStatus = () =>
    state.template?.published === true ? "published" : "draft";
  const designRow = (id: string, published: boolean, paged: boolean) => ({
    id: `d-${id}`,
    title: id,
    collection: null,
    entry: `${collection}/${id}`,
    entryCollection: collection,
    entryId: id,
    status: published ? "published" : "draft",
    content: paged ? PAGED : PLAIN,
  });
  /**
   * Write `id`'s own design: given, updated to `published` (and `paged`, its
   * list split into pages or not), or removed. The design stands as written
   * before its hook runs, since the hook reads on the write's transaction,
   * which sees the write.
   */
  const design = async (
    id: string,
    operation: "create" | "update" | "delete",
    published = false,
    paged = state.designs.get(id)?.paged ?? false
  ) => {
    const was = state.designs.get(id);
    const before =
      was === undefined ? undefined : designRow(id, was.published, was.paged);
    if (operation === "delete") state.designs.delete(id);
    else state.designs.set(id, { published, paged });
    await run("templates", {
      operation,
      id: `d-${id}`,
      data: operation === "delete" ? before : designRow(id, published, paged),
      originalData: operation === "update" ? before : undefined,
    });
  };
  const alternateRow = (id: string, published: boolean, paged: boolean) => ({
    id,
    title: id,
    collection: null,
    alternateOf: collection,
    status: published ? "published" : "draft",
    content: paged ? PAGED : PLAIN,
  });
  /**
   * Write alternate `id`: made, or changed to `published` and `paged`. It
   * stands as written before its hook runs, as a design's does.
   */
  const alternate = async (id: string, published: boolean, paged: boolean) => {
    const was = state.alternates.get(id);
    state.alternates.set(id, { published, paged });
    await run("templates", {
      operation: was === undefined ? "create" : "update",
      id,
      data: alternateRow(id, published, paged),
      originalData:
        was === undefined
          ? undefined
          : alternateRow(id, was.published, was.paged),
    });
  };
  /** Entry `id` picks alternate `template`, or the default with null. */
  const pick = async (
    id: string,
    template: string | null,
    context?: Readonly<Record<string, unknown>>
  ) => {
    const was = state.picks.get(id);
    const row = (picked: string) => ({
      id: `k-${id}`,
      entry: `${collection}/${id}`,
      entryCollection: collection,
      entryId: id,
      template: picked,
    });
    if (template === null) state.picks.delete(id);
    else state.picks.set(id, template);
    await run("template-picks", {
      operation:
        template === null ? "delete" : was === undefined ? "create" : "update",
      id: `k-${id}`,
      data: row(template ?? was ?? ""),
      originalData: was === undefined ? undefined : row(was),
      ...(context === undefined ? {} : { context }),
    });
  };
  /** Republish the collection's template with its list paged or not. */
  const repageTemplate = async (paged: boolean) => {
    const before = templateRow(templateStatus(), state.templatePaged);
    state.templatePaged = paged;
    await run("templates", {
      operation: "update",
      id: "t1",
      data: templateRow(templateStatus(), paged),
      originalData: before,
    });
  };
  return {
    held,
    entryReads,
    pageReads,
    addressReads: () => addressReads,
    refusal,
    /** Make the collection one that may, or may no longer, have a template. */
    setEligible: (eligible: boolean) => {
      state.eligible = eligible;
    },
    /** Save the entry `id`, published unless said, with the slug `id`. */
    save: async (id: string, status: "published" | "draft" = "published") => {
      const data = { id, slug: id, status };
      await run(entryHook, { collection, operation: "create", id, data });
      state.entries.set(id, data);
    },
    /** Delete the entry `id`, then its own design in the same delete. */
    deleteWithDesign: async (id: string) => {
      const data = state.entries.get(id);
      await run(entryHook, { collection, operation: "delete", id, data });
      await design(id, "delete");
      state.entries.delete(id);
    },
    // A template's write stands as written before its hook runs, as a
    // design's does, since the hook reads on the write's transaction.
    publishTemplate: async () => {
      const before = templateRow(templateStatus());
      state.template = {
        published: true,
        address: state.template?.address ?? null,
      };
      await run("templates", {
        operation: "update",
        id: "t1",
        data: templateRow("published"),
        originalData: before,
      });
    },
    unpublishTemplate: async () => {
      const before = templateRow(templateStatus());
      state.template = {
        published: false,
        address: state.template?.address ?? null,
      };
      await run("templates", {
        operation: "update",
        id: "t1",
        data: templateRow("draft"),
        originalData: before,
      });
    },
    deleteTemplate: async () => {
      const before = templateRow(templateStatus());
      state.template = null;
      await run("templates", {
        operation: "delete",
        id: "t1",
        data: before,
      });
    },
    giveDesign: (id: string, published = false, paged = false) =>
      design(id, "create", published, paged),
    publishDesign: (id: string, paged?: boolean) =>
      design(id, "update", true, paged),
    unpublishDesign: (id: string) => design(id, "update", false),
    removeDesign: (id: string) => design(id, "delete"),
    repageTemplate,
    alternate,
    pick,
    pickReads,
  };
}

describe("an entry drawn with the alternate template it picked", () => {
  it("holds its list's later pages while the published alternate it picked pages one, and gives them up when it picks the default back", async () => {
    const h = designHarness({ declared: true, templatePaged: false });
    await h.save("hello");
    await h.save("other");
    await h.alternate("a1", true, true);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);

    await h.pick("hello", "a1");
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
      "space /blog/hello posts:hello",
    ]);

    await h.pick("hello", null);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);
  });

  it("gives up later pages the default pages for an entry whose picked alternate pages none", async () => {
    const h = designHarness({ declared: true, templatePaged: true });
    await h.save("hello");
    await h.alternate("a1", true, false);
    expect(h.held()).toContain("space /blog/hello posts:hello");

    await h.pick("hello", "a1");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });

  it("moves the later pages of the entries that picked an alternate when it is published, unpublished or repaged", async () => {
    const h = designHarness({ declared: true, templatePaged: false });
    await h.save("hello");
    await h.save("other");
    await h.alternate("a1", false, true);
    await h.pick("hello", "a1");
    // A draft alternate draws nothing: the default does, which pages none.
    expect(h.held()).not.toContain("space /blog/hello posts:hello");

    await h.alternate("a1", true, true);
    expect(h.held()).toContain("space /blog/hello posts:hello");
    expect(h.held()).not.toContain("space /blog/other posts:other");

    await h.alternate("a1", true, false);
    expect(h.held()).not.toContain("space /blog/hello posts:hello");
  });

  it("follows the paging default again when a picked alternate that pages none is published, then unpublished", async () => {
    const h = designHarness({ declared: true, templatePaged: true });
    await h.save("hello");
    await h.alternate("a1", false, false);
    await h.pick("hello", "a1");
    // A draft alternate draws nothing: the paging default does.
    expect(h.held()).toContain("space /blog/hello posts:hello");

    await h.alternate("a1", true, false);
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    await h.alternate("a1", false, false);
    expect(h.held()).toContain("space /blog/hello posts:hello");
  });

  it("reads the designs and picks of an alternate's entries together, never one entry at a time", async () => {
    const h = designHarness({ declared: true, templatePaged: false });
    for (const id of ["one", "two", "three"]) await h.save(id);
    await h.alternate("a1", false, true);
    for (const id of ["one", "two", "three"]) await h.pick(id, "a1");
    h.pickReads.length = 0;

    await h.alternate("a1", true, true);

    expect(h.held()).toEqual(
      expect.arrayContaining([
        "space /blog/one posts:one",
        "space /blog/two posts:two",
        "space /blog/three posts:three",
      ])
    );
    expect(h.pickReads).toEqual([]);
  });

  it("leaves a pick a cascade deletes to the cascade, which settles its entries together", async () => {
    const h = designHarness({ declared: true, templatePaged: false });
    await h.save("hello");
    await h.alternate("a1", true, true);
    await h.pick("hello", "a1");
    expect(h.held()).toContain("space /blog/hello posts:hello");
    h.pickReads.length = 0;

    await h.pick("hello", null, { "pageBuilder.pickCascade": true });

    // Nothing settled by the pick's own delete.
    expect(h.pickReads).toEqual([]);
    expect(h.held()).toContain("space /blog/hello posts:hello");
  });

  it("keeps an entry's own published design over its pick", async () => {
    const h = designHarness({ declared: true, templatePaged: false });
    await h.save("hello");
    await h.giveDesign("hello", true, false);
    await h.alternate("a1", true, true);
    await h.pick("hello", "a1");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });
});

describe("an entry drawn with its own design", () => {
  it("keeps its address when its collection's template is unpublished, and the other entries give theirs up", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);

    await h.unpublishTemplate();

    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });

  it("keeps its address when its collection's template is deleted, where the address is declared in code", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true);

    await h.deleteTemplate();

    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });

  it("keeps its address at a runtime collection's stored address when the template is unpublished", async () => {
    const h = designHarness({ declared: false });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true);

    await h.unpublishTemplate();

    expect(h.held()).toEqual(["address /events/hello events:hello"]);
  });

  it("holds nothing once a runtime collection's template is deleted, since no address is left, and later writes change nothing", async () => {
    const h = designHarness({ declared: false });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true);

    await h.deleteTemplate();
    expect(h.held()).toEqual([]);

    // Neither a save nor the design's unpublish and publish finds an
    // address to hold, and none of them fails.
    await h.save("hello");
    await h.unpublishDesign("hello");
    await h.publishDesign("hello");
    expect(h.held()).toEqual([]);
  });

  it("is claimed when its own design is published under an unpublished template, and given up when the design is unpublished or removed", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.save("other");
    await h.unpublishTemplate();
    await h.giveDesign("hello");
    expect(h.held()).toEqual([]);

    await h.publishDesign("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    await h.unpublishDesign("hello");
    expect(h.held()).toEqual([]);

    await h.publishDesign("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
    await h.removeDesign("hello");
    expect(h.held()).toEqual([]);
  });

  it("is held when saved under an unpublished template while its own design is published, and an entry without one is not", async () => {
    const h = designHarness({ declared: true, templatePublished: false });
    await h.giveDesign("hello", true);

    await h.save("hello");
    await h.save("other");

    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });

  it("is not served while the entry itself is a draft, though its own design is published", async () => {
    const h = designHarness({ declared: true, templatePublished: false });
    await h.save("hello", "draft");

    // The design's publish finds no published entry to claim for.
    await h.giveDesign("hello", true);
    expect(h.held()).toEqual([]);

    await h.save("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    // Back to a draft, the entry gives its address up, design or not.
    await h.save("hello", "draft");
    expect(h.held()).toEqual([]);
  });

  it("keeps its address when its own design is unpublished or removed while the template is published", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.giveDesign("hello", true);

    await h.unpublishDesign("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
    await h.removeDesign("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);
  });

  it("is never claimed again by its design's delete when the entry itself is deleted", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.giveDesign("hello", true);

    // The entry's delete gives its address up; the design deleted with it
    // reads the entry as still committed, and must not claim for it.
    await h.deleteWithDesign("hello");

    expect(h.held()).toEqual([]);
  });
});

describe("a template with many entries drawn with their own designs", () => {
  it("reads those entries in batches when it is unpublished, never one read per entry", async () => {
    const h = designHarness({ declared: true });
    const ids = Array.from(
      { length: 250 },
      (_, at) => `e${String(at).padStart(3, "0")}`
    );
    for (const id of ids) {
      await h.save(id);
      // Under the published template, a design's publish changes no claim
      // and reads no entry.
      await h.giveDesign(id, true);
    }
    expect(h.entryReads).toEqual([]);

    await h.unpublishTemplate();

    // Every entry is still served, by its own design.
    expect(h.held()).toHaveLength(250);
    expect(h.held()).toContain("address /blog/e249 posts:e249");
    // Three reads, each of at most a hundred ids, covering every entry
    // once: one read per entry would be 250 reads of one.
    expect(h.entryReads.map(read => read.length)).toEqual([100, 100, 50]);
    expect(h.entryReads.flat().sort()).toEqual(ids);
  });
});

describe("an entry drawn with its own design in a collection that may no longer have a template", () => {
  it("is not claimed when its design is published, and is once the collection may have a template again (the control)", async () => {
    const h = designHarness({ declared: false, templatePublished: false });
    await h.save("hello");
    await h.giveDesign("hello");
    // Made localized: its template and stored address remain.
    h.setEligible(false);

    await h.publishDesign("hello");
    expect(h.held()).toEqual([]);

    // CONTROL: the same publish, with the collection eligible again,
    // claims the address, so the gate is what held it back.
    await h.unpublishDesign("hello");
    h.setEligible(true);
    await h.publishDesign("hello");
    expect(h.held()).toEqual(["address /events/hello events:hello"]);
  });

  it("gives its address up when its design is unpublished, and does not claim it back when the design is published again", async () => {
    const h = designHarness({ declared: false, templatePublished: false });
    await h.save("hello");
    await h.giveDesign("hello", true);
    expect(h.held()).toEqual(["address /events/hello events:hello"]);

    h.setEligible(false);
    await h.unpublishDesign("hello");
    await h.publishDesign("hello");

    expect(h.held()).toEqual([]);
  });

  it("is not claimed by its own save under an unpublished template, and is once the collection may have a template again (the control)", async () => {
    const h = designHarness({ declared: false, templatePublished: false });
    await h.giveDesign("hello", true);
    h.setEligible(false);

    await h.save("hello");
    expect(h.held()).toEqual([]);

    // CONTROL: the same save, with the collection eligible again, holds
    // the address its own design serves it at.
    h.setEligible(true);
    await h.save("hello");
    expect(h.held()).toEqual(["address /events/hello events:hello"]);
  });

  it("keeps nothing when the collection's template is unpublished, own design or not", async () => {
    const h = designHarness({ declared: false });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true);
    h.setEligible(false);

    await h.unpublishTemplate();

    // Where the collection may still have a template, the entry with a
    // published own design keeps its address (see "keeps its address at a
    // runtime collection's stored address when the template is
    // unpublished" above).
    expect(h.held()).toEqual([]);
  });
});

describe("an entry drawn with a design that splits a list into pages", () => {
  it("holds its list's later pages with its address while its template pages, and gives them up when the template stops", async () => {
    const h = designHarness({ declared: true, templatePaged: true });
    await h.save("hello");
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "space /blog/hello posts:hello",
    ]);

    await h.repageTemplate(false);
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    await h.repageTemplate(true);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "space /blog/hello posts:hello",
    ]);
  });

  it("holds no later pages while its template splits no list, and gives them all up when the entry is unpublished", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    await h.repageTemplate(true);
    await h.save("hello", "draft");
    expect(h.held()).toEqual([]);
  });

  it("holds later pages for the one entry whose own design pages where the template does not", async () => {
    const h = designHarness({ declared: true });
    await h.save("hello");
    await h.save("other");

    await h.giveDesign("hello", true, true);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
      "space /blog/hello posts:hello",
    ]);

    // Its own save keeps them, drawn by its own design.
    await h.save("hello");
    expect(h.held()).toContain("space /blog/hello posts:hello");

    // Republished with its list no longer paged, then unpublished, removed.
    await h.publishDesign("hello", false);
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);
    await h.publishDesign("hello", true);
    expect(h.held()).toContain("space /blog/hello posts:hello");
    await h.unpublishDesign("hello");
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);
    await h.publishDesign("hello", true);
    await h.removeDesign("hello");
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "address /blog/other posts:other",
    ]);
  });

  it("gives up its later pages for an own design that pages no list over a template that does, and takes them back when it is removed", async () => {
    const h = designHarness({ declared: true, templatePaged: true });
    await h.save("hello");
    await h.giveDesign("hello", true, false);
    expect(h.held()).toEqual(["address /blog/hello posts:hello"]);

    await h.removeDesign("hello");
    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "space /blog/hello posts:hello",
    ]);
  });

  it("keeps the later pages of an entry served by its own paged design when the template is unpublished, and the others give up all", async () => {
    const h = designHarness({ declared: true, templatePaged: true });
    await h.save("hello");
    await h.save("other");
    await h.giveDesign("hello", true, true);

    await h.unpublishTemplate();

    expect(h.held()).toEqual([
      "address /blog/hello posts:hello",
      "space /blog/hello posts:hello",
    ]);
  });

  describe("while the start-up pass has not claimed every page", () => {
    it("leaves the entry waiting for its list's later pages where a page no claim holds yet is published among them, when its paged template is published", async () => {
      const h = designHarness({
        declared: true,
        templatePublished: false,
        templatePaged: true,
        unclaimedPages: { p2: "blog/hello/page/2" },
      });
      await h.save("hello");

      await h.publishTemplate();

      // The page holds its own address, claimed first on the publish's
      // transaction, and the entry waits for its later pages behind it.
      expect(h.held()).toEqual([
        "address /blog/hello posts:hello",
        "address /blog/hello/page/2 pages:p2",
        "waiting /blog/hello posts:hello",
      ]);
      expect(h.pageReads.length).toBeGreaterThan(0);
    });

    it("refuses the entry's save under a paged template where such a page is published among its later pages, naming the page", async () => {
      const h = designHarness({
        declared: true,
        templatePaged: true,
        unclaimedPages: { p2: "blog/hello/page/2" },
      });

      const words = await h.refusal(h.save("hello"));

      expect(words).toContain("/blog/hello/page/2 is already the address of");
      expect(words).toContain("p2");
    });

    it("reads every published page once for a template's whole walk", async () => {
      const h = designHarness({
        declared: true,
        templatePublished: false,
        templatePaged: true,
        unclaimedPages: { p9: "elsewhere/page/2" },
      });
      await h.save("hello");
      await h.save("other");

      await h.publishTemplate();

      expect(h.pageReads).toHaveLength(1);
      expect(h.held()).toEqual([
        "address /blog/hello posts:hello",
        "address /blog/other posts:other",
        "space /blog/hello posts:hello",
        "space /blog/other posts:other",
      ]);
    });

    it("goes over each published page once for a template's whole walk, however many entries it settles", async () => {
      const pages = 20;
      const h = designHarness({
        declared: true,
        templatePublished: false,
        templatePaged: true,
        unclaimedPages: Object.fromEntries(
          Array.from({ length: pages }, (_, i) => [
            `p${i}`,
            `elsewhere-${i}/page/2`,
          ])
        ),
      });
      const entries = ["a", "b", "c", "d", "e"];
      for (const slug of entries) await h.save(slug);
      const before = h.addressReads();

      await h.publishTemplate();

      // Each page's addresses are gone over once, when the pages are read
      // for the walk, and never again for each entry settled: an entry
      // looks up only the pages standing in its own list's space.
      expect(h.addressReads() - before).toBe(pages);
      expect(h.held()).toEqual([
        ...entries.map(slug => `address /blog/${slug} posts:${slug}`),
        ...entries.map(slug => `space /blog/${slug} posts:${slug}`),
      ]);
    });

    it("still claims, for each entry, only the pages standing in its own list's space", async () => {
      const h = designHarness({
        declared: true,
        templatePublished: false,
        templatePaged: true,
        unclaimedPages: {
          p2: "blog/hello/page/2",
          p3: "blog/hello/page/3",
          q2: "blog/other/page/2",
          r2: "elsewhere/page/2",
        },
      });
      await h.save("hello");
      await h.save("other");
      await h.save("third");

      await h.publishTemplate();

      expect(h.held()).toEqual([
        "address /blog/hello posts:hello",
        "address /blog/hello/page/2 pages:p2",
        "address /blog/hello/page/3 pages:p3",
        "address /blog/other posts:other",
        "address /blog/other/page/2 pages:q2",
        "address /blog/third posts:third",
        "space /blog/third posts:third",
        "waiting /blog/hello posts:hello",
        "waiting /blog/hello posts:hello",
        "waiting /blog/other posts:other",
      ]);
    });
  });

  it("claims its later pages when its template is first published paged, at a runtime collection's stored address", async () => {
    const h = designHarness({
      declared: false,
      templatePublished: false,
      templatePaged: true,
    });
    await h.save("hello");
    expect(h.held()).toEqual([]);

    await h.publishTemplate();

    expect(h.held()).toEqual([
      "address /events/hello events:hello",
      "space /events/hello events:hello",
    ]);
  });
});
