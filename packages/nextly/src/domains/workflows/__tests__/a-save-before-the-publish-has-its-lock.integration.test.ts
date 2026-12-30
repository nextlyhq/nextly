/**
 * A save that commits after a publish began and before the publish holds the document's lock is
 * never put live by an approval that didn't see it, and never passed over: the publish is refused
 * and the live page stays as it was.
 *
 * The publish's transaction reads first and locks later, and the save commits in between
 * (`saveBeforeTheLock`). At READ COMMITTED the reads under the lock see the save. At REPEATABLE
 * READ, which a MySQL site may keep, the transaction's plain reads go on answering from before the
 * save, a language's newest version and its review state among them. The newest version of any
 * language is a locking read, so a change that reaches the shared part, as a text in a field group
 * does, is seen there and refused by its content. A language's own title is not: the older version
 * passes every comparison, and the review state's revision, compared by the statement that closes
 * the review, is what refuses it. SQLite has one writer at a time, so there the save commits just
 * before the transaction opens.
 *
 * Asked of two doors: the editor's Publish, and a scheduled release's, which gives no version of
 * the document and so has the review gate alone to stop it. Which level a row ran at, and which of
 * the gate's checks refused the release (`refusedBy`), is asserted, not assumed. The controls take
 * those checks out one by one: the next one refuses, and with none left the page goes live
 * otherwise than it was approved, so the rows can fail.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import type {
  TransactionContext,
  TransactionIsolationLevel,
} from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import { runAsReleaseRun } from "../../versions/stale-version";
import { VersionsRepository } from "../../versions/versions-repository";
import type * as ApprovedContent from "../approved-content";
import { documentTableOn } from "../part-versions";
import { reviewWorkflow } from "../preset";
import { reviewStateOf } from "../review-api";
import type * as ReviewStates from "../review-state-repository";
import {
  readDocumentReviewStates,
  readReviewState,
} from "../review-state-repository";
import { takeWorkflowStep } from "../steps";

type States = Awaited<ReturnType<typeof ReviewStates.readDocumentReviewStates>>;

/**
 * The gate's checks a control takes out, every one in place otherwise, and which of them refused
 * since the save committed, in turn.
 */
const without = vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
  return {
    revision: false,
    content: false,
    states: undefined as unknown,
    refused: [] as ("revision" | "content")[],
  };
});
vi.mock("../review-state-repository", async importOriginal => {
  const real = await importOriginal<typeof ReviewStates>();
  return {
    ...real,
    readDocumentReviewStates: async (
      ...asked: Parameters<typeof real.readDocumentReviewStates>
    ) =>
      (without.states as States | undefined) ??
      (await real.readDocumentReviewStates(...asked)),
    deletePartReviewStateAt: async (
      ...asked: Parameters<typeof real.deletePartReviewStateAt>
    ) => {
      const stands =
        (await real.deletePartReviewStateAt(...asked)) || without.revision;
      if (!stands) without.refused.push("revision");
      return stands;
    },
  };
});
vi.mock("../approved-content", async importOriginal => {
  const real = await importOriginal<typeof ApprovedContent>();
  return {
    ...real,
    holdsApprovedContent: async (
      ...asked: Parameters<typeof real.holdsApprovedContent>
    ) => {
      const same =
        (await real.holdsApprovedContent(...asked)) || without.content;
      if (!same) without.refused.push("content");
      return same;
    },
  };
});
perLanguageStorageSuite();

/** The levels a site's transactions run at, the server's own where none is named. */
const LEVELS: Record<TestDialect, readonly TransactionIsolationLevel[]> = {
  sqlite: ["serializable"],
  postgresql: ["read committed"],
  mysql: ["read committed", "repeatable read"],
};
const KINDS = ["entry", "Single"] as const;
type Kind = (typeof KINDS)[number];
const DOORS = ["the editor's Publish", "a release"] as const;
type Door = (typeof DOORS)[number];
type Check = "state" | "content" | "revision";

/**
 * The saves that come in between, and which check stops a release over each where the publish's
 * reads are from before it. Where they see it, the review state it withdrew does, before any other.
 */
const SAVES: {
  what: string;
  locale: string;
  change: Doc;
  inGroups: boolean;
  olderBy: Check;
}[] = [
  {
    what: "the language's title",
    locale: "en",
    change: { title: "unseen" },
    inGroups: true,
    olderBy: "revision",
  },
  {
    what: "the language's title, no field group filled",
    locale: "en",
    change: { title: "unseen" },
    inGroups: false,
    olderBy: "revision",
  },
  {
    what: "its title and a text in its field group",
    locale: "en",
    change: { title: "unseen", card: { words: "unseen" } },
    inGroups: true,
    olderBy: "content",
  },
  {
    what: "a shared value, in French",
    locale: "fr",
    change: { size: 9 },
    inGroups: true,
    olderBy: "content",
  },
];

/** The checks taken out, and what then stops a release. */
interface Control {
  save: string;
  out: Check[];
  by: Check | "nothing";
}
const TITLE = "the language's title";
const IN_GROUP = "its title and a text in its field group";
const CONTROLS: Control[] = [
  { save: TITLE, out: ["state"], by: "content" },
  { save: TITLE, out: ["state", "content"], by: "revision" },
  { save: TITLE, out: ["state", "content", "revision"], by: "nothing" },
];
const OLDER_CONTROLS: Control[] = [
  { save: TITLE, out: ["revision"], by: "nothing" },
  { save: IN_GROUP, out: ["revision"], by: "content" },
  { save: IN_GROUP, out: ["content"], by: "revision" },
  { save: IN_GROUP, out: ["content", "revision"], by: "nothing" },
];

describeEachDialect("a save before the publish has its lock", dialect => {
  let t: TestNextly;
  let api: Awaited<ReturnType<typeof documentRequests>>;

  beforeEach(async () => {
    const kept = {
      status: true,
      localized: true,
      versions: { drafts: true },
      workflow: reviewWorkflow(),
      fields: [
        text({ name: "title", localized: true }),
        number({ name: "size", localized: false }),
        fieldGroup({ name: "card", component: "card" }),
      ],
    };
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: "card",
          fields: [
            text({ name: "words" }),
            number({
              name: "price",
              dbType: "decimal",
              precision: 12,
              scale: 6,
            }),
          ],
        }),
      ],
      collections: [defineCollection({ slug: "posts", ...kept })],
      singles: [defineSingle({ slug: "about", ...kept })],
    });
    api = await documentRequests(t, await superAdminUser(t, "editor"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    Object.assign(without, {
      revision: false,
      content: false,
      states: undefined,
      refused: [],
    });
    await t.destroy();
  });

  /**
   * A document of `kind`, live in English, and how each of its doors is used. Without `inGroups`
   * its field group is empty, so nothing of it is judged with the shared part.
   */
  async function livePage(kind: Kind, inGroups = true) {
    const first = {
      title: "live",
      size: 1,
      ...(inGroups ? { card: { words: "live", price: 5.5 } } : {}),
      status: "published",
      _overwrite: true,
      _withoutReview: { reason: "The page as it stands" },
    };
    const scopeSlug = kind === "Single" ? "about" : "posts";
    let path = `singles/${scopeSlug}`;
    if (kind === "Single") {
      await t.nextly.updateSingle({
        slug: scopeSlug,
        locale: "en",
        data: first,
      } as never);
    } else {
      const { item } = await t.nextly.create({
        collection: scopeSlug,
        locale: "en",
        data: { ...first, slug: "page" },
      } as never);
      path = `collections/${scopeSlug}/entries/${String((item as Doc).id)}`;
    }
    const read = (draft: boolean) =>
      api.read(path, "en", `&status=all&depth=0&draft=${String(draft)}`);
    const document = {
      scopeKind: kind === "Single" ? "single" : "collection",
      scopeSlug,
      entryId: String((await read(false)).id),
    } as const;
    /** What `door` answers: null once it is published, or why it wasn't. */
    const publish = async (door: Door): Promise<string | null> => {
      if (door === "the editor's Publish") {
        const answer = await api.save(path, "en", { status: "published" });
        return answer.status === 200 ? null : JSON.stringify(answer.json);
      }
      const move = { locale: "en", data: { status: "published" } };
      return runAsReleaseRun(
        document,
        (): Promise<unknown> =>
          kind === "Single"
            ? t.nextly.updateSingle({ slug: scopeSlug, ...move } as never)
            : t.nextly.update({
                collection: scopeSlug,
                id: document.entryId,
                ...move,
              } as never)
      ).then(
        () => null,
        (error: unknown) =>
          JSON.stringify([
            (error as { code?: unknown }).code,
            (error as { publicData?: unknown }).publicData,
          ])
      );
    };
    const save = (locale: string, body: Doc) =>
      api.ok(api.save(path, locale, body));
    /** The review state of `part`: whether it holds an approval, and its revision. */
    const review = async (part: string | null) => {
      const state = await readReviewState(t.adapter as never, {
        ...document,
        part,
      });
      return {
        approved: state?.approval != null,
        revision: state?.revision ?? 0,
      };
    };
    return { document, read, publish, save, review };
  }

  /** `livePage` with a change to English and to a shared value, saved and approved. */
  async function approvedPage(kind: Kind, inGroups = true) {
    const page = await livePage(kind, inGroups);
    await page.save("en", {
      title: "approved",
      size: 2,
      ...(inGroups ? { card: { words: "approved", price: 7.25 } } : {}),
    });
    const caller = { kind: "user", userId: "editor" } as const;
    const { document } = page;
    for (const step of ["submit", "approve"]) {
      for (const part of [null, "en"]) {
        const state = await reviewStateOf(t.adapter as never, document, caller);
        const { revision, version } = state.parts.find(p => p.part === part)!;
        await takeWorkflowStep(
          t.adapter as never,
          {
            document,
            step,
            parts: [part],
            seen: [{ part, revision, version }],
            comment: "Read",
            caller,
          } as never
        );
      }
    }
    return page;
  }

  /**
   * Has `save` commit, as another request, once the next transaction that locks `document` has read
   * and before it locks, that transaction at `level`. Answers with English's newest version as that
   * transaction read it before the save, and again once it held the lock.
   */
  async function saveBeforeTheLock(
    document: Awaited<ReturnType<typeof livePage>>["document"],
    level: TransactionIsolationLevel,
    save: () => Promise<unknown>
  ) {
    const asAnotherRequest = AsyncLocalStorage.snapshot();
    const { table } = await documentTableOn(document);
    const newestOn = async (db: TransactionContext) =>
      (
        await new VersionsRepository(db).newestVersionNoByLocale(document, [
          "en",
        ])
      ).get("en");
    const seen: { first?: number; locked?: number } = {};
    let waits = true;
    const open = t.adapter.transaction.bind(t.adapter);
    const saved = async () => {
      waits = false;
      await asAnotherRequest(save);
      without.refused = [];
    };
    vi.spyOn(t.adapter, "transaction").mockImplementation(
      async (work, options) => {
        if (!waits) return open(work, options);
        if (dialect === "sqlite") {
          await saved();
          return open(work, options);
        }
        return open(
          async tx => {
            const first = await newestOn(tx);
            // Each of the ways a write takes the row's lock.
            const { lockRow, select, selectOne } = tx;
            const beforeLocking = async (on: string, locks: boolean) => {
              if (!waits || !locks || on !== table) return false;
              await saved();
              return true;
            };
            const locking = <A extends [string, ...unknown[]], R>(
              method: (...args: A) => Promise<R>,
              locks: (...args: A) => boolean
            ) =>
              async function (...args: A): Promise<R> {
                const mine = await beforeLocking(args[0], locks(...args));
                const answer = await method.apply(tx, args);
                if (mine) {
                  Object.assign(seen, { first, locked: await newestOn(tx) });
                }
                return answer;
              };
            const forUpdate = (_on: string, asked?: unknown) =>
              (asked as { forUpdate?: boolean } | undefined)?.forUpdate ===
              true;
            Object.assign(tx, {
              lockRow: locking(lockRow, () => true),
              select: locking(select as never, forUpdate),
              selectOne: locking(selectOne as never, forUpdate),
            });
            return work(tx);
          },
          { ...options, isolationLevel: level }
        );
      }
    );
    return seen;
  }

  /** That the publish's own reads were from before the save at REPEATABLE READ, and only there. */
  function expectReadAs(
    level: TransactionIsolationLevel,
    seen: { first?: number; locked?: number }
  ) {
    if (dialect === "sqlite") return;
    expect(seen.first).toEqual(expect.any(Number));
    if (level === "repeatable read") expect(seen.locked).toBe(seen.first);
    else expect(seen.locked).toBeGreaterThan(seen.first!);
  }

  /** Which check stopped the release: the review state as read under the lock, or a later one. */
  const refusedBy = () => without.refused[0] ?? "state";

  describe.each(LEVELS[dialect])("at %s", level => {
    const older = level === "repeatable read";

    describe.each(KINDS)("of an approved %s", kind => {
      it.each(SAVES.flatMap(saved => DOORS.map(door => ({ ...saved, door }))))(
        "is kept, $what: $door",
        async ({ door, locale, change, inGroups, olderBy }) => {
          const page = await approvedPage(kind, inGroups);
          // The part the save changes: English, or what every language shares.
          const part = locale === "en" ? "en" : null;
          const before = await page.review(part);
          let after = before;
          const seen = await saveBeforeTheLock(
            page.document,
            level,
            async () => {
              await page.save(locale, change);
              after = await page.review(part);
            }
          );

          const refused = await page.publish(door);

          // French has a version of its own, so only a save in English is one of English's.
          if (locale === "en") expectReadAs(level, seen);
          expect(before.approved).toBe(true);
          expect(after.approved).toBe(false);
          expect(after.revision).toBeGreaterThan(before.revision);
          expect(refused).toMatch(/CONFLICT|NOT_APPROVED/);
          // The editor's Publish is also held by the document's own version, before the gate.
          if (door === "a release") {
            // A Single's save in French withdraws the shared part's approval and leaves English's,
            // whose content holds the shared value too and refuses it.
            const seenBy =
              kind === "Single" && locale === "fr" ? "content" : "state";
            expect(refusedBy()).toBe(older ? olderBy : seenBy);
          }
          expect(await page.review(part)).toEqual(after);
          expect(await page.read(false)).toMatchObject({
            title: "live",
            size: 1,
          });
          // The save that came in between still waits, with what it was saved over.
          expect(await page.read(true)).toMatchObject({
            title: "approved",
            size: 2,
            ...(inGroups ? { card: { words: "approved" } } : {}),
            ...change,
          });
        }
      );

      it.each(DOORS)("that nobody makes, doesn't refuse it: %s", async door => {
        const page = await approvedPage(kind);
        await saveBeforeTheLock(page.document, level, () => Promise.resolve());

        expect(await page.publish(door)).toBeNull();
        expect(await page.read(false)).toMatchObject({
          title: "approved",
          size: 2,
          card: { words: "approved" },
        });
      });

      it.each(older ? OLDER_CONTROLS : CONTROLS)(
        "with $out taken out and $save saved, is stopped by $by",
        async ({ save, out, by }) => {
          const { change } = SAVES.find(saved => saved.what === save)!;
          const page = await approvedPage(kind);
          const approved = await readDocumentReviewStates(
            t.adapter as never,
            page.document
          );
          const seen = await saveBeforeTheLock(
            page.document,
            level,
            async () => {
              await page.save("en", change);
              Object.assign(without, {
                revision: out.includes("revision"),
                content: out.includes("content"),
                states: out.includes("state") ? approved : undefined,
              });
            }
          );

          const refused = await page.publish("a release");

          expectReadAs(level, seen);
          const { title } = await page.read(false);
          if (by === "nothing") {
            expect(refused).toBeNull();
            expect(title).toBe(older ? "approved" : "unseen");
          } else {
            expect(refused).toMatch(/CONFLICT|NOT_APPROVED/);
            expect(refusedBy()).toBe(by);
            expect(title).toBe("live");
          }
        }
      );
    });

    it.each(KINDS)("of a live %s nobody submitted, is not live", async kind => {
      const page = await livePage(kind);
      const seen = await saveBeforeTheLock(page.document, level, () =>
        page.save("en", { title: "unseen", size: 9 })
      );

      const refused = await page.publish("a release");

      expectReadAs(level, seen);
      // Read from before the save, nothing waits, and the publish puts nothing new live.
      if (older) expect(refused).toBeNull();
      else expect(refused).toMatch(/NOT_APPROVED/);
      expect(await page.read(false)).toMatchObject({ title: "live", size: 1 });
      expect(await page.read(true)).toMatchObject({ title: "unseen", size: 9 });
    });
  });
});
