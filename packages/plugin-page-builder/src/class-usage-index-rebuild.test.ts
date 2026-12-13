/**
 * Whether rebuilding the index walks every document, repairs what disagrees,
 * and refuses to report a pass it did not complete.
 *
 * The stores are observed rather than reimplemented: the cases assert the calls
 * the code actually made, so a test cannot go on passing after the line it
 * watches is edited.
 *
 * @module class-usage-index-rebuild.test
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";

import { classUsageIndex } from "./class-usage-reconcile";
import { usageTarget } from "./class-usage-write";
import {
  rebuildClassUsageIndex,
  rebuildPageBuilderUsageIndexes,
  walkUsageIndexes,
  type ClassUsageDocumentStore,
} from "./class-usage-index-rebuild";
import { componentUsageIndex } from "./component-usage";
import type { ClassUsageIndexStore } from "./class-usage-maintenance";

const documentUsing = (...classes: string[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "n1", type: "core/text", version: 1, props: {}, classes }],
});

/** A document store answering one page, recording how it was asked. */
function documentStore(items: unknown[], pages = 1) {
  const calls: string[] = [];
  const store: ClassUsageDocumentStore = {
    find: async args => {
      calls.push(
        `find:page=${args.page}:sort=${args.sort}:locale=${args.locale}:variant=${args.variant}`
      );
      return { items, meta: { hasNext: args.page < pages } };
    },
    // Answers from the same fixture the walk reads, so a document present in
    // `items` is present here too — which is what makes a MISSING one a real
    // absence rather than an artefact of two fakes disagreeing.
    exists: async ({ id }) =>
      items.some(i => (i as { id?: string } | null)?.id === id),
  };
  return { store, calls };
}

/**
 * An index store holding fixed rows and recording every write.
 *
 * `find` honours EVERY predicate it is handed rather than the one the cases
 * happen to care about. A fake that filters on a subset answers for rows the
 * real query would exclude, so a subject dimension the code fails to bind is
 * invisible — the fake supplies the filtering the code omitted.
 *
 * `create` records the variant for the mirror-image reason: a row is filed
 * under a subject, and a recorder that keeps only the class cannot tell a row
 * filed under the requested variant from one filed under a hardcoded value.
 */
function indexStore(rows: Record<string, unknown>[] = []) {
  const calls: string[] = [];
  const store: ClassUsageIndexStore = {
    find: async args => {
      const matches = (row: Record<string, unknown>) =>
        Object.entries(args.where).every(
          ([column, predicate]) => row[column] === predicate.equals
        );
      return { items: rows.filter(matches), meta: { hasNext: false } };
    },
    create: async args => {
      calls.push(
        `create:${String(args.data.variant)}:${String(args.data.entityKey)}:${String(args.data.classId)}`
      );
      return {};
    },
    delete: async args => {
      calls.push(`delete:${args.id}`);
      return {};
    },
  };
  return { store, calls };
}

describe("rebuilding the class-usage index", () => {
  it("indexes every document it walks, keyed by its own id", async () => {
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
      { id: "page-2", content: documentUsing("card") },
    ]);
    const index = indexStore();

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: index.store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    expect(report).toEqual({
      scanned: 2,
      repaired: 2,
      undetermined: 0,
      unrepaired: 0,
      orphansRemoved: 0,
    });
    expect(index.calls).toEqual([
      "create:published:page-1:hero",
      "create:published:page-2:card",
    ]);
  });

  it("orders by id, which the writes it makes cannot move", async () => {
    // Offset paging reads position N of an ORDERED set. Ordering by anything
    // this walk rewrites reshuffles documents between queries and skips some,
    // and `updatedAt` — the obvious ordering for a maintenance pass — is
    // exactly the key a write moves.
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
    ]);

    await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: indexStore().store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    expect(docs.calls).toEqual([
      "find:page=1:sort=id:locale=:variant=published",
    ]);
  });

  it("scans a document already in agreement WITHOUT repairing it", async () => {
    // The common case on a second run. `scanned` and `repaired` answer
    // different questions, and a rebuild that reported every document as
    // repaired would say it had rewritten a site it left alone.
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
    ]);
    const index = indexStore([
      {
        id: "r1",
        scope: "collection",
        entity: "pages",
        entityKey: "page-1",
        field: "content",
        locale: "",
        variant: "published",
        classId: "hero",
        // The one block the document has wearing it, as a current row holds.
        blocks: 1,
      },
    ]);

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: index.store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    expect(report).toEqual({
      scanned: 1,
      repaired: 0,
      undetermined: 0,
      unrepaired: 0,
      orphansRemoved: 0,
    });
    expect(index.calls).toEqual([]);
  });

  it("counts a document it could not read whole as undetermined", async () => {
    // Reported apart from `scanned` because the two mean opposite things to a
    // caller deciding whether a class is safe to delete: a scanned document
    // answered, and one of these did not.
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `n${i}`,
      type: "core/text",
      version: 1,
      props: {},
      classes: [`c${i}`],
    }));
    const docs = documentStore([
      {
        id: "page-1",
        content: { formatVersion: 1, kind: "page", nodes: many },
      },
    ]);

    const report = await rebuildClassUsageIndex({
      documents: docs.store,
      index: indexStore().store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
      limits: { ...DEFAULT_LIMITS, maxNodes: 5 },
    });

    expect(report).toEqual({
      scanned: 1,
      repaired: 1,
      undetermined: 1,
      unrepaired: 0,
      orphansRemoved: 0,
    });
  });

  it("skips an item it cannot read an id out of, rather than failing the walk", async () => {
    // Persisted data arrives unvalidated. Losing the whole rebuild over one
    // unreadable row would leave every LATER document stale, and the later ones
    // are the ones nobody knows to look at.
    const docs = documentStore([
      null,
      { noId: true },
      { id: "page-1", content: documentUsing("hero") },
    ]);
    const index = indexStore();

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: index.store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    expect(report).toEqual({
      scanned: 1,
      repaired: 1,
      undetermined: 0,
      unrepaired: 0,
      orphansRemoved: 0,
    });
    expect(index.calls).toEqual(["create:published:page-1:hero"]);
  });

  it("refuses to report a pass whose walk it could not finish", async () => {
    // The guard running out means documents after that point were never read.
    // A report reads as a completed pass and its numbers are the same numbers a
    // complete run would produce, so returning one would record a successful
    // rebuild over a site only partly walked.
    const endless: ClassUsageDocumentStore = {
      find: async () => ({ items: [], meta: { hasNext: true } }),
      exists: async () => false,
    };

    await expect(
      rebuildClassUsageIndex({
        limits: DEFAULT_LIMITS,
        documents: endless,
        index: indexStore().store,
        collection: "pages",
        field: "content",
        // Not localized, which is what the empty string means here.
        locale: "",
        variant: "published",
      })
    ).rejects.toThrow(/stopped after \d+ pages/);
  });
});

describe("the locale a rebuild reads under", () => {
  it("asks the document store for the SAME locale the rows are filed under", async () => {
    // The Direct API resolves a localized field from the query's locale. Filing
    // rows under one locale while reading another records one translation's
    // classes as another's — and removes the rows for classes only the real
    // translation uses, which is the under-count that permits deleting a class
    // a page still renders.
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
    ]);
    const index = indexStore();

    await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: index.store,
      collection: "pages",
      field: "content",
      locale: "fr",
      variant: "published",
    });

    expect(docs.calls).toEqual([
      "find:page=1:sort=id:locale=fr:variant=published",
    ]);
    expect(index.calls).toEqual(["create:published:page-1:hero"]);
  });
});

describe("the variant a rebuild reads under", () => {
  it("asks the document store for the SAME variant the rows are filed under", async () => {
    // A collection with drafts holds two documents under one id. The subject
    // records which one a row describes, so the query has to be the one that
    // was asked for — otherwise the rows are labelled `draft` and hold the
    // published document's classes.
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
    ]);

    await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index: indexStore().store,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "draft",
    });

    expect(docs.calls).toEqual(["find:page=1:sort=id:locale=:variant=draft"]);
  });

  it("indexes DIFFERENT classes for the two variants of one document", async () => {
    // The assertion above names how the variant travels; this one names what
    // it is for, and survives a change to how it is threaded. A store that is
    // never told which variant to read answers both passes from the same
    // document, so the two runs produce identical rows — a class only the
    // draft applies is then absent from the index, and reads as safe to delete
    // while a pending draft still uses it.
    //
    // The fixture decides what "different" means, but only the production code
    // consulting the variant can obtain it: an implementation that drops the
    // variant gets `published` for both and the two row sets match.
    const byVariant: Record<string, unknown[]> = {
      published: [{ id: "page-1", content: documentUsing("hero") }],
      draft: [{ id: "page-1", content: documentUsing("hero", "promo") }],
    };
    const documents: ClassUsageDocumentStore = {
      find: async args => ({
        items: byVariant[args.variant] ?? [],
        meta: { hasNext: false },
      }),
      exists: async () => true,
    };

    const rowsFor = async (variant: "published" | "draft") => {
      const index = indexStore();
      await rebuildClassUsageIndex({
        limits: DEFAULT_LIMITS,
        documents,
        index: index.store,
        collection: "pages",
        field: "content",
        // Not localized, which is what the empty string means here.
        locale: "",
        variant,
      });
      return index.calls;
    };

    const published = await rowsFor("published");
    const draft = await rowsFor("draft");

    expect(published).toEqual(["create:published:page-1:hero"]);
    expect(draft).toEqual([
      "create:draft:page-1:hero",
      "create:draft:page-1:promo",
    ]);
    expect(draft).not.toEqual(published);
  });
});

describe("rows whose document no longer exists", () => {
  it("removes them, and counts them apart from repairs", async () => {
    // A document deleted through a path that bypassed maintenance never appears
    // in the walk, so its rows survive a rebuild that reports success. The
    // class it referenced then reads as used by a document nobody can open.
    const docs = documentStore([
      { id: "page-1", content: documentUsing("hero") },
    ]);
    const rows = [
      {
        id: "r1",
        scope: "collection",
        entity: "pages",
        entityKey: "page-1",
        field: "content",
        locale: "",
        variant: "published",
        classId: "hero",
        // The one block the document has wearing it, as a current row holds.
        blocks: 1,
      },
      {
        id: "r9",
        scope: "collection",
        entity: "pages",
        entityKey: "deleted-page",
        field: "content",
        locale: "",
        variant: "published",
        classId: "ghost",
      },
    ];
    const calls: string[] = [];
    const index: ClassUsageIndexStore = {
      find: async args => {
        const key = args.where.entityKey?.equals;
        // The sweep asks WITHOUT an entityKey; maintenance asks with one.
        return {
          items:
            key === undefined ? rows : rows.filter(r => r.entityKey === key),
          meta: { hasNext: false },
        };
      },
      create: async () => ({}),
      delete: async args => {
        calls.push(`delete:${args.id}`);
        return {};
      },
    };

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      index,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    // `page-1` was seen and agreed, so nothing was repaired. `deleted-page` was
    // never seen, so its row went.
    expect(report).toEqual({
      scanned: 1,
      repaired: 0,
      undetermined: 0,
      unrepaired: 0,
      orphansRemoved: 1,
    });
    expect(calls).toEqual(["delete:r9"]);
  });
});

describe("a document the walk missed but which still exists", () => {
  it("keeps its rows rather than sweeping them as orphans", async () => {
    // The walk pages by OFFSET over a collection other writers can change, so
    // a live document can be absent from the visited set through no fault of
    // its own: deleting one ahead of the cursor shifts a later document behind
    // the next offset. Sweeping it would delete the rows of a document the
    // site still serves, which under-counts and permits deleting a class it
    // renders.
    const rows = [
      {
        id: "r5",
        scope: "collection",
        entity: "pages",
        entityKey: "shifted-page",
        field: "content",
        locale: "",
        variant: "published",
        classId: "hero",
      },
    ];
    const deletes: string[] = [];
    const index: ClassUsageIndexStore = {
      find: async args => ({
        items: args.where.entityKey?.equals === undefined ? rows : [],
        meta: { hasNext: false },
      }),
      create: async () => ({}),
      delete: async args => {
        deletes.push(args.id);
        return {};
      },
    };

    // The walk returns nothing — the document was shifted past the cursor —
    // but the store still has it.
    const documents: ClassUsageDocumentStore = {
      find: async () => ({ items: [], meta: { hasNext: false } }),
      exists: async ({ id }) => id === "shifted-page",
    };

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents,
      index,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "published",
    });

    expect(report.orphansRemoved).toBe(0);
    expect(deletes).toEqual([]);
  });
});

describe("a variant of a document that no longer exists", () => {
  /**
   * One draft row, and stores that answer per variant.
   *
   * `draftLives` is the only thing that differs between the two cases below,
   * so the pair is a must-differ control: if the sweep ignored the variant it
   * would return the same answer for both, and the two expectations could not
   * both hold.
   */
  const sweepWithDraft = async (draftLives: boolean) => {
    const rows = [
      {
        id: "r1",
        scope: "collection",
        entity: "pages",
        entityKey: "page-1",
        field: "content",
        locale: "",
        variant: "draft",
        classId: "hero",
      },
    ];
    const deletes: string[] = [];
    const index: ClassUsageIndexStore = {
      find: async args => ({
        items: rows.filter(r =>
          Object.entries(args.where).every(
            ([column, predicate]) =>
              (r as Record<string, unknown>)[column] === predicate.equals
          )
        ),
        meta: { hasNext: false },
      }),
      create: async () => ({}),
      delete: async args => {
        deletes.push(args.id);
        return {};
      },
    };

    const documents: ClassUsageDocumentStore = {
      // The draft pass reaches no document: a discarded working draft is not
      // returned by a draft-scoped read.
      find: async () => ({ items: [], meta: { hasNext: false } }),
      // The published document is still there in BOTH cases. Only the draft
      // moves, which is what makes the variant the operative input.
      exists: async ({ variant }) =>
        variant === "published" ? true : draftLives,
    };

    const report = await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents,
      index,
      collection: "pages",
      field: "content",
      // Not localized, which is what the empty string means here.
      locale: "",
      variant: "draft",
    });
    return { report, deletes };
  };

  it("sweeps its rows once that variant is gone", async () => {
    // Discarding a working draft leaves the published document untouched, so a
    // check asking only whether SOME document has this id answers `true` for a
    // draft that no longer exists. Its rows then survive every future pass —
    // permanently, because the sweep is the only thing that could remove them
    // and it is the thing that could not see the difference. The classes that
    // draft applied stay counted as in use and can never be deleted.
    const { report, deletes } = await sweepWithDraft(false);

    expect(report.orphansRemoved).toBe(1);
    expect(deletes).toEqual(["r1"]);
  });

  it("keeps them while that variant still exists", async () => {
    // The control, and the half that has to stay true: a live draft missed by
    // an offset walk must not lose its rows. Scoping the question does not
    // weaken the bias towards keeping them, it only stops the check answering
    // for a document nobody asked about.
    const { report, deletes } = await sweepWithDraft(true);

    expect(report.orphansRemoved).toBe(0);
    expect(deletes).toEqual([]);
  });
});

describe("the coordinates an existence check is asked in", () => {
  it("carries the subject's locale as well as its variant", async () => {
    // A working draft can be per-locale, so the same reasoning that scopes the
    // check by variant scopes it by locale: asked in the wrong translation, it
    // answers for a document nobody indexed. Asserted on the ARGUMENTS rather
    // than on an outcome, because a fixture whose locales agree cannot tell a
    // check that reads the field from one that ignores it.
    const asked: string[] = [];
    const rows = [
      {
        id: "r1",
        scope: "collection",
        entity: "pages",
        entityKey: "gone-page",
        field: "content",
        locale: "fr",
        variant: "draft",
        classId: "hero",
      },
    ];
    const index: ClassUsageIndexStore = {
      find: async args => ({
        items: rows.filter(r =>
          Object.entries(args.where).every(
            ([column, predicate]) =>
              (r as Record<string, unknown>)[column] === predicate.equals
          )
        ),
        meta: { hasNext: false },
      }),
      create: async () => ({}),
      delete: async () => ({}),
    };
    const documents: ClassUsageDocumentStore = {
      find: async () => ({ items: [], meta: { hasNext: false } }),
      exists: async ({ id, locale, variant }) => {
        asked.push(`${id}:${locale}:${variant}`);
        return true;
      },
    };

    await rebuildClassUsageIndex({
      limits: DEFAULT_LIMITS,
      documents,
      index,
      collection: "pages",
      field: "content",
      locale: "fr",
      variant: "draft",
    });

    expect(asked).toEqual(["gone-page:fr:draft"]);
  });
});

describe("repairing every index a site maintains", () => {
  /** A store that keeps whole rows, so each index's own columns are visible. */
  function recordingStore() {
    const written: Record<string, unknown>[] = [];
    const store: ClassUsageIndexStore = {
      find: async () => ({ items: [], meta: { hasNext: false } }),
      create: async args => {
        written.push(args.data);
        return {};
      },
      delete: async () => ({}),
    };
    return { store, written };
  }

  /** A store that cannot answer at all, as an unavailable index table reads. */
  function unavailableStore(message: string): ClassUsageIndexStore {
    return {
      find: async () => {
        throw new Error(message);
      },
      create: async () => ({}),
      delete: async () => ({}),
    };
  }

  /**
   * A page carrying a reference for BOTH indexes.
   *
   * A class alone would leave the component index with nothing to derive, so a
   * test asserting the sibling was repaired would fail on a fixture that never
   * gave it anything to write rather than on the behaviour it names.
   */
  const onePage = (id: string, klass: string) => ({
    id,
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        { id: "a", type: "core/text", version: 1, props: {}, classes: [klass] },
        {
          id: `${id}-i`,
          type: "nextly/component-instance",
          version: 1,
          props: { componentId: "header" },
        },
      ],
    },
  });

  /** An index store holding fixed rows and recording its deletes. */
  function storeHolding(rows: Record<string, unknown>[]) {
    const deleted: string[] = [];
    const store: ClassUsageIndexStore = {
      find: async args => {
        const key = args.where.entityKey?.equals;
        // The sweep asks WITHOUT an entityKey; maintenance asks with one.
        return {
          items:
            key === undefined ? rows : rows.filter(r => r.entityKey === key),
          meta: { hasNext: false },
        };
      },
      create: async () => ({}),
      delete: async args => {
        deleted.push(args.id);
        return {};
      },
    };
    return { store, deleted };
  }

  it("keeps the DEPRECATED entry point raising rather than reporting", async () => {
    // Code written against the published signature puts the call in a `try`
    // and cannot inspect a field that did not exist when it was written. The
    // walk behind it now reports failures instead of raising them, so the
    // wrapper restores the contract its callers compiled against: reporting
    // here would turn a failed repair into a silent success for every one.
    const docs = documentStore([onePage("page-1", "hero")]);

    await expect(
      rebuildClassUsageIndex({
        limits: DEFAULT_LIMITS,
        documents: docs.store,
        index: unavailableStore("class index unavailable"),
        collection: "pages",
        field: "content",
        locale: "",
        variant: "published",
      })
    ).rejects.toThrow("class index unavailable");
  });

  it("sweeps the COMPONENT index's orphan rows, not only the class index's", async () => {
    // The sweep decodes rows through an index descriptor, and one index's
    // reader answers null for another's rows. Swept through the class reader,
    // every component row is skipped for having no `classId` — so the sweep
    // examines nothing, removes nothing, and reports a clean pass. The rows of
    // a document deleted outside the hook then count for ever.
    const docs = documentStore([onePage("page-1", "hero")]);
    const classes = storeHolding([
      {
        id: "c-orphan",
        scope: "collection",
        entity: "pages",
        entityKey: "deleted-page",
        field: "content",
        locale: "",
        variant: "published",
        classId: "ghost",
      },
    ]);
    const components = storeHolding([
      {
        id: "k-orphan",
        scope: "collection",
        entity: "pages",
        entityKey: "deleted-page",
        field: "content",
        locale: "",
        variant: "published",
        kind: "reference",
        componentId: "ghost-component",
      },
    ]);

    const report = await rebuildPageBuilderUsageIndexes({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      classIndex: classes.store,
      componentIndex: components.store,
      tokenIndex: recordingStore().store,
      formIndex: recordingStore().store,
      collection: "pages",
      field: "content",
      locale: "",
      variant: "published",
    });

    // BOTH asserted: the class half is the control. Without it a sweep that
    // removed nothing at all would fail this test for the wrong reason, and
    // one that removed everything would pass it for the wrong reason.
    expect({
      classOrphan: classes.deleted.includes("c-orphan"),
      componentOrphan: components.deleted.includes("k-orphan"),
      orphansRemoved: report.orphansRemoved,
    }).toEqual({
      classOrphan: true,
      componentOrphan: true,
      orphansRemoved: 2,
    });
  });

  it("repairs the OTHER indexes when one of them cannot be reached", async () => {
    // The rebuild is the remedy for a stale index, so abandoning the walk at
    // the first store that cannot answer means the repair path fails in
    // exactly the circumstances it exists for — and it abandoned every
    // remaining DOCUMENT too, not merely the failing index.
    const docs = documentStore([onePage("page-1", "hero")]);
    const healthy = recordingStore();

    const report = await rebuildPageBuilderUsageIndexes({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      classIndex: unavailableStore("class index unavailable"),
      componentIndex: healthy.store,
      tokenIndex: recordingStore().store,
      formIndex: recordingStore().store,
      collection: "pages",
      field: "content",
      locale: "",
      variant: "published",
    });

    expect({
      // The sibling was repaired anyway, which is the property.
      sibling: healthy.written.length > 0,
      // And the report SAYS it was not a whole repair, rather than reading as
      // a clean rebuild that happened to write less.
      unrepaired: report.unrepaired,
      cause: (report.failure as Error).message,
      scanned: report.scanned,
    }).toEqual({
      sibling: true,
      unrepaired: 1,
      cause: "class index unavailable",
      scanned: 1,
    });
  });

  it("walks the documents AFTER one that could not be repaired", async () => {
    // The costly half of aborting: every later document keeps rows that
    // disagree with it, and the later ones are the ones nobody knows to check.
    const docs = documentStore([
      onePage("page-1", "hero"),
      onePage("page-2", "banner"),
    ]);
    const healthy = recordingStore();

    const report = await rebuildPageBuilderUsageIndexes({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      classIndex: unavailableStore("class index unavailable"),
      componentIndex: healthy.store,
      tokenIndex: recordingStore().store,
      formIndex: recordingStore().store,
      collection: "pages",
      field: "content",
      locale: "",
      variant: "published",
    });

    expect({ scanned: report.scanned, unrepaired: report.unrepaired }).toEqual({
      scanned: 2,
      unrepaired: 2,
    });
  });

  it("reports a rebuild that repaired everything as carrying NO failure", async () => {
    // The control. Without it, a report that always carried a failure would
    // satisfy both assertions above.
    const docs = documentStore([onePage("page-1", "hero")]);
    const classes = recordingStore();
    const components = recordingStore();

    const report = await rebuildPageBuilderUsageIndexes({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      classIndex: classes.store,
      componentIndex: components.store,
      tokenIndex: recordingStore().store,
      formIndex: recordingStore().store,
      collection: "pages",
      field: "content",
      locale: "",
      variant: "published",
    });

    expect({
      failure: report.failure,
      unrepaired: report.unrepaired,
    }).toEqual({ failure: undefined, unrepaired: 0 });
  });

  it("fills EVERY index from one walk, through the entry point a host can reach", async () => {
    // The upgrade case, and the reason this entry point exists. An installation
    // that already held pages gets an empty component index and it fills only
    // for pages saved AFTER the upgrade, so every stored reference stays
    // invisible until somebody resaves the page. An empty index answers
    // "references nothing" — the answer a delete check acts on.
    //
    // Exercised through `rebuildPageBuilderUsageIndexes` rather than by handing
    // a targets list to the walk, because the targets list names
    // package-internal descriptors: a test that builds one proves the WALK
    // repairs what it is given, and says nothing about whether a host can name
    // both indexes in the first place.
    const docs = documentStore([
      {
        id: "page-1",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "a",
              type: "core/text",
              version: 1,
              props: {},
              classes: ["hero"],
              styles: { base: { base: { color: { $token: "color.brand" } } } },
            },
            {
              id: "i1",
              type: "nextly/component-instance",
              version: 1,
              props: { componentId: "header" },
            },
          ],
        },
      },
    ]);
    const classes = recordingStore();
    const components = recordingStore();
    const tokens = recordingStore();

    await rebuildPageBuilderUsageIndexes({
      limits: DEFAULT_LIMITS,
      documents: docs.store,
      classIndex: classes.store,
      componentIndex: components.store,
      tokenIndex: tokens.store,
      formIndex: recordingStore().store,
      collection: "pages",
      field: "content",
      locale: "",
      variant: "published",
    });

    // Both asserted together, and each against the rows only ITS descriptor
    // produces: either alone passes on a rebuild that repaired one index and
    // silently skipped the other, which is the defect itself, and comparing
    // row counts would pass on the two stores wired to the same descriptor.
    expect({
      classes: classes.written.map(r => r.classId),
      components: components.written.map(r => r.componentId),
      tokens: tokens.written.map(r => r.tokenId),
    }).toEqual({
      classes: ["hero"],
      components: ["header"],
      tokens: ["color.brand"],
    });
  });
});

describe("a walk resumed across ticks", () => {
  /** Three pages in id order, each using its own class, listed by keyset. */
  const pages = ["a", "b", "c"].map(id => ({
    id,
    content: documentUsing(`class-${id}`),
  }));

  /** A document store that pages by id after `after`, as the real one does. */
  function keysetStore() {
    const asked: (string | undefined)[] = [];
    const store: ClassUsageDocumentStore = {
      find: async args => {
        asked.push(args.after);
        const items = pages.filter(
          page => args.after === undefined || page.id > args.after
        );
        return { items, meta: { hasNext: false } };
      },
      exists: async ({ id }) => pages.some(page => page.id === id),
    };
    return { store, asked };
  }

  /** The rows a finished first tick left for page `a`. */
  const rowOfA = {
    id: "row-a",
    scope: "collection",
    entity: "pages",
    entityKey: "a",
    field: "content",
    locale: "",
    variant: "published",
    classId: "class-a",
  };

  const scope = {
    collection: "pages",
    field: "content",
    locale: "",
    variant: "published" as const,
    limits: DEFAULT_LIMITS,
  };

  it("stops after the document the budget ran out on, and records it", async () => {
    const { store } = keysetStore();
    const index = indexStore();
    const checkpoints: string[] = [];

    const walk = await walkUsageIndexes(
      {
        ...scope,
        documents: store,
        targets: [usageTarget(classUsageIndex, index.store)],
      },
      {
        checkpoint: async cursor => {
          checkpoints.push(cursor);
        },
        // Spent from the first check, so one document is all this tick does.
        stop: () => true,
      }
    );

    expect(walk.finished).toBe(false);
    expect(checkpoints).toEqual(["a"]);
    expect(index.calls).toEqual(["create:published:a:class-a"]);
  });

  it("resumes after the cursor, and the sweep keeps the earlier tick's rows", async () => {
    // The second tick never sees page `a`, so `a` is missing from the visited
    // set. Read as an orphan for that, its rows would go, and the class it
    // renders would read as unused. The existence check is what keeps them.
    const { store, asked } = keysetStore();
    const deletes: string[] = [];
    const index: ClassUsageIndexStore = {
      find: async args =>
        args.where.entityKey === undefined
          ? { items: [rowOfA], meta: { hasNext: false } }
          : { items: [], meta: { hasNext: false } },
      create: async () => ({}),
      delete: async args => {
        deletes.push(args.id);
        return {};
      },
    };

    const walk = await walkUsageIndexes(
      {
        ...scope,
        documents: store,
        targets: [usageTarget(classUsageIndex, index)],
      },
      { after: "a", checkpoint: async () => undefined, stop: () => false }
    );

    expect(asked).toEqual(["a"]);
    expect(walk).toMatchObject({ finished: true, report: { scanned: 2 } });
    expect(deletes).toEqual([]);
  });

  it("does not move its cursor past a document it could not repair", async () => {
    // The next tick resumes at the last cursor recorded. One recorded past a
    // failed document would leave that document unrepaired for good, while
    // the scope was later recorded as walked.
    const { store } = keysetStore();
    const checkpoints: string[] = [];
    const failing: ClassUsageIndexStore = {
      find: async () => ({ items: [], meta: { hasNext: false } }),
      create: async () => {
        throw new Error("the index store is unavailable");
      },
      delete: async () => ({}),
    };

    const walk = await walkUsageIndexes(
      {
        ...scope,
        documents: store,
        targets: [usageTarget(classUsageIndex, failing)],
      },
      {
        checkpoint: async cursor => {
          checkpoints.push(cursor);
        },
        stop: () => false,
      }
    );

    expect(walk.report.unrepaired).toBe(3);
    expect(checkpoints).toEqual([]);
  });
});
