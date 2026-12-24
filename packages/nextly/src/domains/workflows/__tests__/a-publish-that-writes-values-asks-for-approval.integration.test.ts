/**
 * Under a workflow, a publish asks for approval whenever it puts something new live, on every
 * configured dialect and in both storage layouts (drafts kept whole, and kept by part under
 * per-language storage).
 *
 * Something new is either a pending draft the publish promotes, or values the publishing request
 * itself writes beside its status. A part that is live with nothing pending, published again with
 * new values in the same request, is new content all the same, and so is a shared value a
 * one-language publish writes for every language. Every door a save can publish through is
 * asked: a REST save naming a status, a batch save by ids, an update by query and the Direct
 * API's trusted update with no reason, for entries and for Singles, translated and not.
 *
 * An approved draft is held to what was approved: values the publish writes beside the status
 * are judged with it, so a value that was never shown to a reviewer does not go live on another
 * part's approval. A document that keeps no translations holds its draft in its one part, its
 * shared one, even where per-language storage keeps that draft under a language.
 *
 * The controls keep the rule from being satisfied by refusing everything: a status-only publish
 * of an approved draft goes live, so does one that sends the values it was approved with, a
 * publish without review with a reason goes past, and a role without publish is still refused by
 * its permission before the workflow is asked.
 *
 * A field rewrite changes the live copy in place, outside any publish, so no approval covers it:
 * under a workflow it is refused unless it names a publish without review, with a reason, which
 * only a caller who may publish without review is let through on.
 *
 * Each refusal is observed as a visitor would see it (the earlier live values), not only as an
 * error.
 */

// Set before the harness boots (env validation reads it once), so a session can be signed.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { wrapCollectionsForPlugin } from "../../../plugins/service-opts";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionService } from "../../collections/services/collection-service";
import { WITHOUT_REVIEW_KEY } from "../../collections/services/save-door-gate";
import { ContentEventsRepository } from "../../content-events/repository";
import { defineWorkflow } from "../define-workflow";
import { PUBLISH_WITHOUT_REVIEW } from "../permissions";
import { REVIEW_STATE_EVENT_KINDS } from "../review-state-events";
import { takeWorkflowStep, type WorkflowCaller } from "../steps";

import { person } from "./helpers/step-harness";

/** Draft → Review → Approved, which allows publishing. */
const gated = defineWorkflow({
  slug: "gated",
  label: "Gated",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "review", label: "Review" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "submit",
      label: "Submit",
      kind: "submit",
      from: "draft",
      to: "review",
      primary: true,
    },
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "review",
      to: "approved",
      permission: "sign-off",
      primary: true,
    },
  ],
});

type Doc = Record<string, unknown>;
type Kind = "collection" | "single";

/** The four shapes of document: an entry or a Single, keeping translations or not. */
interface Target {
  name: string;
  kind: Kind;
  translated: boolean;
}
const TARGETS: readonly Target[] = [
  { name: "a translated entry", kind: "collection", translated: true },
  { name: "an untranslated entry", kind: "collection", translated: false },
  { name: "a translated Single", kind: "single", translated: true },
  { name: "an untranslated Single", kind: "single", translated: false },
];

/** Table names of this file's own, so files sharing these slugs never share a table. */
const ENTRIES = { true: "pv_pages", false: "pv_plain" } as const;
/** Singles are one document each, so every case gets Singles of its own. */
const SINGLE_CASES = 16;
const singleSlug = (translated: boolean, slot: number) =>
  `pv_${translated ? "t" : "u"}${slot}`;

const drafts = { status: true, versions: { drafts: true } } as const;
/** Visitors may read whatever is published, so a visitor's read shows what went live. */
const visitorsRead = { access: { read: () => true } } as const;
/** A translated title beside a value every language shares. */
const translatedFields = [
  text({ name: "title", localized: true }),
  text({ name: "code", localized: false }),
];
const untranslatedFields = [text({ name: "title" })];

const ALL_SLUGS = [
  ENTRIES.true,
  ENTRIES.false,
  ...[true, false].flatMap(translated =>
    Array.from({ length: SINGLE_CASES }, (_, slot) =>
      singleSlug(translated, slot)
    )
  ),
];

/** A signed-in person's session, as a browser sends it. */
async function sessionOf(userId: string): Promise<Record<string, string>> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return { cookie: `nextly_session=${token}` };
}

interface Answer {
  status: number;
  json: Doc;
}

/** One REST request, through the route handlers an app mounts. */
async function rest(
  method: "POST" | "PATCH",
  path: string,
  headers: Record<string, string>,
  body: unknown
): Promise<Answer> {
  const handlers = createDynamicHandlers();
  const request = new Request(`http://localhost/api/${path}`, {
    method,
    headers: {
      ...headers,
      origin: "http://localhost",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const context = {
    params: Promise.resolve({ params: path.split("?")[0].split("/") }),
  };
  const response =
    method === "POST"
      ? await handlers.POST(request, context)
      : await handlers.PATCH(request, context);
  const text = await response.text();
  return {
    status: response.status,
    json: text === "" ? {} : (JSON.parse(text) as Doc),
  };
}

/** The codes and paths a refusal names, as one string to search. */
const refusalText = (answer: Answer) => JSON.stringify(answer.json);

/** The code a refused call threw and the refusal codes its public data names, as one string. */
async function thrownRefusal(call: Promise<unknown>): Promise<string> {
  const error = await call.then(
    () => {
      throw new Error("the call was not refused");
    },
    (thrown: { code?: unknown; publicData?: unknown }) => thrown
  );
  return `${String(error.code)} ${JSON.stringify(error.publicData)}`;
}

/**
 * The rows a batch answer names as refused for the workflow, with nothing written: a batch answers
 * each row it refused beside the rows it wrote, and the refusal names why a part may not go live.
 */
function refusedRows(answer: Answer): string[] {
  expect(answer.status).toBe(200);
  expect(answer.json.items).toEqual([]);
  const errors = (answer.json.errors ?? []) as Doc[];
  for (const error of errors) {
    expect(String(error.message)).toMatch(
      /does not allow publishing|no current approval/
    );
  }
  return errors.map(error => String(error.id));
}

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a publish asks for approval whenever it puts something new live (%s, drafts kept by part: %s)",
  (dialect, byPart) => {
    let t: TestNextly;
    let publisher: Record<string, string>;
    let editor: Record<string, string>;
    let emergency: Record<string, string>;
    let rita: WorkflowCaller;
    let nextSingle = { true: 0, false: 0 };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        // A visitor's read is judged by the Public role a real boot makes.
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: ENTRIES.true,
            localized: true,
            ...drafts,
            ...visitorsRead,
            workflow: gated,
            fields: translatedFields,
          }),
          defineCollection({
            slug: ENTRIES.false,
            ...drafts,
            ...visitorsRead,
            workflow: gated,
            fields: untranslatedFields,
          }),
        ],
        singles: [true, false].flatMap(translated =>
          Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: singleSlug(translated, slot),
              ...drafts,
              ...visitorsRead,
              workflow: gated,
              ...(translated
                ? { localized: true, fields: translatedFields }
                : { fields: untranslatedFields }),
            })
          )
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const may = (actions: readonly string[]) =>
        ALL_SLUGS.flatMap(slug =>
          actions.map(action => [action, slug] as const)
        );
      await person(t, "paula", may(["read", "update", "publish", "unpublish"]));
      publisher = await sessionOf("paula");
      await person(t, "eddie", may(["read", "update"]));
      editor = await sessionOf("eddie");
      await person(
        t,
        "erin",
        may(["read", "update", "publish", PUBLISH_WITHOUT_REVIEW])
      );
      emergency = await sessionOf("erin");
      rita = await person(t, "rita", may(["read", "sign-off"]));
      nextSingle = { true: 0, false: 0 };
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document of `target`, live in English (its shared part with it), nothing pending. */
    interface Live {
      target: Target;
      slug: string;
      id: string;
      /** The REST path of the document. */
      path: string;
      /** `?locale=en` where the document keeps translations. */
      en: string;
    }

    const live0 = (target: Target): Doc =>
      target.translated
        ? { title: "Live title", code: "live-code" }
        : { title: "Live title" };

    /** Puts a new document of `target` live in English past review, as trusted set-up code. */
    async function liveDocument(target: Target): Promise<Live> {
      const en = target.translated ? "?locale=en" : "";
      const setUp = {
        ...live0(target),
        status: "published",
        [WITHOUT_REVIEW_KEY]: { reason: "Set up as published" },
        _overwrite: true,
      };
      if (target.kind === "collection") {
        const slug = ENTRIES[String(target.translated) as "true" | "false"];
        const handler = t.getService(
          "collectionsHandler"
        ) as CollectionsHandler;
        const created = await handler.createEntry(
          { collectionName: slug, overrideAccess: true },
          live0(target)
        );
        const id = String((created.data as Doc).id);
        const published = await handler.updateEntry(
          {
            collectionName: slug,
            entryId: id,
            overrideAccess: true,
            ...(target.translated ? { locale: "en" } : {}),
          },
          setUp
        );
        if (!published.success) throw new Error("set-up publish refused");
        return {
          target,
          slug,
          id,
          path: `collections/${slug}/entries/${id}`,
          en,
        };
      }
      const key = String(target.translated) as "true" | "false";
      if (nextSingle[key] >= SINGLE_CASES) throw new Error("out of Singles");
      const slug = singleSlug(target.translated, nextSingle[key]++);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: setUp,
        ...(target.translated ? { locale: "en" } : {}),
      } as never);
      const doc = (await t.nextly.findSingle({
        slug: slug as never,
        status: "all",
      } as never)) as Doc;
      return { target, slug, id: String(doc.id), path: `singles/${slug}`, en };
    }

    /** What a visitor reads of the document in English: its live values. */
    async function visitorSees(doc: Live): Promise<Doc> {
      const read = (await (doc.target.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            overrideAccess: false,
            ...(doc.target.translated ? { locale: "en" } : {}),
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            overrideAccess: false,
            ...(doc.target.translated ? { locale: "en" } : {}),
          } as never))) as Doc;
      return doc.target.translated
        ? { title: read.title, code: read.code }
        : { title: read.title };
    }

    /** The version a read of one part of the document names (`_rev`), as a rewrite gives it. */
    async function revisionOf(doc: Live, part: string | null): Promise<string> {
      const locale = part !== null ? { locale: part } : {};
      const read = (await (doc.target.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            overrideAccess: true,
            status: "all",
            ...locale,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            overrideAccess: true,
            status: "all",
            ...locale,
          } as never))) as Doc;
      return String(read._rev);
    }

    /**
     * One part as the document's review read shows it: the version and revision a step is taken
     * against, as the admin takes one from what it showed.
     */
    async function shownPart(
      doc: Live,
      part: string | null
    ): Promise<{ version: string; revision: number }> {
      const review = (await t.nextly.workflows.reviewState({
        document:
          doc.target.kind === "collection"
            ? { collection: doc.slug, id: doc.id }
            : { single: doc.slug },
      } as never)) as unknown as { parts: Doc[] };
      const shown = review.parts.find(each => each.part === part);
      return {
        version: String(shown?.version),
        revision: Number(shown?.revision ?? 0),
      };
    }

    /** Submits and approves each of `parts` (null: the shared part) as they stand now. */
    async function approve(doc: Live, parts: readonly (string | null)[]) {
      for (const part of parts) {
        for (const [step, caller] of [
          ["submit", { kind: "system" }],
          ["approve", rita],
        ] as const) {
          await takeWorkflowStep(t.adapter, {
            document: {
              scopeKind: doc.target.kind,
              scopeSlug: doc.slug,
              entryId: doc.id,
            },
            step,
            parts: [part],
            seen: [{ part, ...(await shownPart(doc, part)) }],
            caller,
          });
        }
      }
    }

    /** The document's parts as its review read shows them. */
    async function reviewParts(doc: Live): Promise<Doc[]> {
      const review = (await t.nextly.workflows.reviewState({
        document:
          doc.target.kind === "collection"
            ? { collection: doc.slug, id: doc.id }
            : { single: doc.slug },
      } as never)) as unknown as { parts: Doc[] };
      return review.parts;
    }

    /** The approvals withdrawn from the document by a save, as its history records them. */
    async function withdrawalsOf(doc: Live) {
      const { items } = await new ContentEventsRepository(t.adapter, {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      }).listForSubject(
        { kind: doc.target.kind, slug: doc.slug, id: doc.id },
        { limit: 100 }
      );
      return items.filter(item => item.kind === "workflow-approval-withdrawn");
    }

    /**
     * Holds a new English title as a pending draft and approves it: the parts an English draft
     * holds, the shared part with it where a language's draft keeps the whole document.
     */
    async function approvedDraft(doc: Live): Promise<void> {
      const held = await rest("PATCH", `${doc.path}${doc.en}`, publisher, {
        title: "Approved title",
        _overwrite: true,
      });
      expect(held.status).toBe(200);
      const parts: (string | null)[] = !doc.target.translated
        ? [null]
        : byPart
          ? ["en"]
          : ["en", null];
      await approve(doc, parts);
    }

    describe.each(TARGETS.map(target => [target.name, target] as const))(
      "%s",
      (_name, target) => {
        it("a publish that writes a new value into a live part with nothing pending is held", async () => {
          const doc = await liveDocument(target);
          const answer = await rest(
            "PATCH",
            `${doc.path}${doc.en}`,
            publisher,
            {
              title: "Unreviewed title",
              status: "published",
              _overwrite: true,
            }
          );
          expect(answer.status).toBe(400);
          expect(refusalText(answer)).toContain("NOT_APPROVED");
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        it("the Direct API's trusted update that publishes new values with no reason is held", async () => {
          const doc = await liveDocument(target);
          const data = {
            title: "Unreviewed title",
            status: "published",
            _overwrite: true,
          };
          const locale = target.translated ? { locale: "en" } : {};
          await expect(
            target.kind === "collection"
              ? t.nextly.update({
                  collection: doc.slug as never,
                  id: doc.id,
                  data,
                  ...locale,
                } as never)
              : t.nextly.updateSingle({
                  slug: doc.slug as never,
                  data,
                  ...locale,
                } as never)
          ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        it("an approved draft published with a value it was not approved with is held", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const answer = await rest(
            "PATCH",
            `${doc.path}${doc.en}`,
            publisher,
            {
              title: "Changed after approval",
              status: "published",
              _overwrite: true,
            }
          );
          // The save withdraws the approval its content moved off, an entry's and a Single's
          // alike, and the publish is judged on what it writes and refused as not approved, so
          // nothing unapproved goes live. Asserted as the workflow's own refusal: a failure of
          // another kind, rolled back, would leave live unchanged too.
          expect(answer.status, refusalText(answer)).toBe(400);
          expect(
            (answer.json.error as { code?: unknown } | undefined)?.code
          ).toBe("VALIDATION_ERROR");
          expect(refusalText(answer)).toContain('"code":"NOT_APPROVED"');
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        // Broken by a save that leaves an approval on content it no longer covers, as a Single's
        // save did: an entry and a Single withdraw it through the one step every save takes.
        it("a save that changes approved content withdraws its approval and returns it to review", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          // The part the English title is kept in: its own where the document keeps
          // translations, the shared one otherwise.
          const edited = target.translated ? "en" : null;
          const before = (await reviewParts(doc)).find(
            part => part.part === edited
          );
          expect(before?.approval).not.toBeNull();

          const saved = await rest("PATCH", `${doc.path}${doc.en}`, publisher, {
            title: "Changed after approval",
            _overwrite: true,
          });
          expect(saved.status, refusalText(saved)).toBe(200);

          const after = (await reviewParts(doc)).find(
            part => part.part === edited
          );
          expect(after).toMatchObject({ approval: null, stage: "review" });
          const withdrawals = await withdrawalsOf(doc);
          expect(withdrawals).toHaveLength(1);
          expect(withdrawals[0]).toMatchObject({
            fromState: "approved",
            toState: "review",
          });
        });

        // Broken by a rewrite that leaves an approval on content it changed: an entry's and a
        // Single's rewrite withdraw it through the one step (`withdrawApprovalsOnRewrite`).
        it("a field rewrite that changes approved content withdraws its approval", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const edited = target.translated ? "en" : null;
          const result = await t.nextly.rewriteField({
            ...(doc.target.kind === "collection"
              ? { collection: doc.slug as never, id: doc.id }
              : { single: doc.slug as never }),
            field: "title",
            ...(doc.target.translated ? { locale: "en" } : {}),
            expectedVersion: await revisionOf(doc, edited),
            set: {
              from: (current: unknown, copy: { form: string }) =>
                copy.form === "draft" ? "Rewritten draft" : current,
            },
            reason: "Correcting a typo in the approved draft",
          } as never);
          expect(result.item.copies.length).toBeGreaterThan(0);

          expect(
            (await reviewParts(doc)).find(part => part.part === edited)
          ).toMatchObject({ approval: null, stage: "review" });
          expect(await withdrawalsOf(doc)).toHaveLength(1);
        });

        // Broken by a restore that records its versions without asking, as a Single's did.
        it("a restore over approved content withdraws its approval", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const edited = target.translated ? "en" : null;
          const where =
            doc.target.kind === "collection"
              ? { collection: doc.slug, id: doc.id }
              : { single: doc.slug };
          const { items } = (await t.nextly.versions.list({
            ...where,
            overrideAccess: true,
          } as never)) as unknown as {
            items: { versionNo: number | null; locale?: string | null }[];
          };
          // The oldest version, of the edited language where the document keeps translations:
          // the content before the approved draft.
          const older = items
            .filter(item => edited === null || item.locale === edited)
            .at(-1);
          expect(older?.versionNo).toBeTypeOf("number");
          await t.nextly.versions.restore({
            ...where,
            versionNo: older?.versionNo ?? 0,
            overrideAccess: true,
            _overwrite: true,
          } as never);

          expect(
            (await reviewParts(doc)).find(part => part.part === edited)
          ).toMatchObject({ approval: null, stage: "review" });
          expect(await withdrawalsOf(doc)).toHaveLength(1);
        });

        it("a save that changes nothing approved keeps its approval", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const approvals = async () =>
            (await reviewParts(doc)).map(part => ({
              part: part.part,
              stage: part.stage,
              approved: (part.approval as Doc | null)?.versionNo ?? null,
            }));
          const before = await approvals();
          expect(before.some(part => part.approved !== null)).toBe(true);

          const saved = await rest("PATCH", `${doc.path}${doc.en}`, publisher, {
            title: "Approved title",
            _overwrite: true,
          });
          expect(saved.status, refusalText(saved)).toBe(200);

          expect(await approvals()).toEqual(before);
          expect(await withdrawalsOf(doc)).toEqual([]);
        });

        it("control: a status-only publish of an approved draft goes live", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const answer = await rest(
            "PATCH",
            `${doc.path}${doc.en}`,
            publisher,
            {
              status: "published",
              _overwrite: true,
            }
          );
          expect(answer.status).toBe(200);
          expect((await visitorSees(doc)).title).toBe("Approved title");
        });

        it("control: an approved draft published with the values it was approved with goes live", async () => {
          const doc = await liveDocument(target);
          await approvedDraft(doc);
          const answer = await rest(
            "PATCH",
            `${doc.path}${doc.en}`,
            publisher,
            {
              title: "Approved title",
              status: "published",
              _overwrite: true,
            }
          );
          expect(answer.status).toBe(200);
          expect((await visitorSees(doc)).title).toBe("Approved title");
        });

        it("control: a publish without review, with a reason, goes past with its new values", async () => {
          const doc = await liveDocument(target);
          const answer = await rest(
            "PATCH",
            `${doc.path}${doc.en}`,
            emergency,
            {
              title: "Emergency title",
              status: "published",
              [WITHOUT_REVIEW_KEY]: { reason: "Correcting a legal notice" },
              _overwrite: true,
            }
          );
          expect(answer.status).toBe(200);
          expect((await visitorSees(doc)).title).toBe("Emergency title");
        });

        it("control: a role without publish is refused by its permission", async () => {
          const doc = await liveDocument(target);
          const answer = await rest("PATCH", `${doc.path}${doc.en}`, editor, {
            title: "Unreviewed title",
            status: "published",
            _overwrite: true,
          });
          expect(answer.status).toBe(403);
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        /** A rewrite of the document's title, as trusted code or a person makes it. */
        async function rewriteTitle(doc: Live, extra: Doc = {}) {
          return t.nextly.rewriteField({
            ...(doc.target.kind === "collection"
              ? { collection: doc.slug as never, id: doc.id }
              : { single: doc.slug as never }),
            field: "title",
            ...(doc.target.translated ? { locale: "en" } : {}),
            expectedVersion: await revisionOf(
              doc,
              doc.target.translated ? "en" : null
            ),
            set: { value: "Rewritten title" },
            reason: "Correcting a typo",
            ...extra,
          } as never);
        }

        it("a field rewrite that changes the live copy needs a publish without review", async () => {
          const doc = await liveDocument(target);
          const refusal = await thrownRefusal(rewriteTitle(doc));
          expect(refusal).toMatch(/^VALIDATION_ERROR .*"NOT_APPROVED"/);
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        it("a field rewrite made for a person who may not publish without review is refused", async () => {
          const doc = await liveDocument(target);
          const refusal = await thrownRefusal(
            rewriteTitle(doc, {
              overrideAccess: false,
              user: { id: "paula", email: "paula@example.test" },
              withoutReview: { reason: "Correcting a legal notice" },
            })
          );
          expect(refusal).toMatch(
            /^VALIDATION_ERROR .*"WITHOUT_REVIEW_REFUSED"/
          );
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        it("control: a field rewrite naming a publish without review, with a reason, goes past and is recorded", async () => {
          const doc = await liveDocument(target);
          await rewriteTitle(doc, {
            withoutReview: { reason: "Correcting a legal notice" },
          });
          expect((await visitorSees(doc)).title).toBe("Rewritten title");
          // Recorded as a publish without review is, with its reason, in the document's history.
          const { items } = await new ContentEventsRepository(t.adapter, {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined,
          }).listForSubject(
            { kind: doc.target.kind, slug: doc.slug, id: doc.id },
            { limit: 100 }
          );
          const recorded = (items as unknown as Doc[]).filter(
            item =>
              item.kind === REVIEW_STATE_EVENT_KINDS.publishedWithoutReview.name
          );
          // The set-up publish is recorded too, under its own reason.
          expect(recorded.map(item => item.note).sort()).toEqual([
            "Correcting a legal notice",
            "Set up as published",
          ]);
        });

        it("control: a field rewrite that changes only a pending draft is not asked about review", async () => {
          const doc = await liveDocument(target);
          const held = await rest("PATCH", `${doc.path}${doc.en}`, publisher, {
            title: "Held title",
            _overwrite: true,
          });
          expect(held.status).toBe(200);
          // The live copy keeps its value; only the draft's moves.
          const result = await t.nextly.rewriteField({
            ...(doc.target.kind === "collection"
              ? { collection: doc.slug as never, id: doc.id }
              : { single: doc.slug as never }),
            field: "title",
            ...(doc.target.translated ? { locale: "en" } : {}),
            expectedVersion: await revisionOf(
              doc,
              doc.target.translated ? "en" : null
            ),
            set: {
              from: (current: unknown, copy: { form: string }) =>
                copy.form === "draft" ? "Rewritten draft" : current,
            },
            reason: "Correcting a typo in the draft",
          } as never);
          expect(result.item.copies.length).toBeGreaterThan(0);
          expect(result.item.copies.every(copy => copy.form === "draft")).toBe(
            true
          );
          expect(await visitorSees(doc)).toEqual(live0(target));
        });

        if (target.translated) {
          it("a field rewrite of a shared value that changes the live copy is held by the shared part", async () => {
            const doc = await liveDocument(target);
            const refusal = await thrownRefusal(
              t.nextly.rewriteField({
                ...(doc.target.kind === "collection"
                  ? { collection: doc.slug as never, id: doc.id }
                  : { single: doc.slug as never }),
                field: "code",
                expectedVersion: await revisionOf(doc, null),
                set: { value: "rewritten-code" },
                reason: "Correcting a code",
              } as never)
            );
            expect(refusal).toMatch(
              /^VALIDATION_ERROR .*"path":"shared".*"NOT_APPROVED"/
            );
            expect(await visitorSees(doc)).toEqual(live0(target));
          });

          it("a publish that writes a new shared value is held by the shared part", async () => {
            const doc = await liveDocument(target);
            const answer = await rest(
              "PATCH",
              `${doc.path}${doc.en}`,
              publisher,
              {
                code: "unreviewed-code",
                status: "published",
                _overwrite: true,
              }
            );
            expect(answer.status).toBe(400);
            expect(refusalText(answer)).toContain('"path":"shared"');
            expect(await visitorSees(doc)).toEqual(live0(target));
          });

          it("another language's publish that writes a shared value is held by the shared part", async () => {
            const doc = await liveDocument(target);
            // French live too, past review, so its publish has nothing of its own to hold.
            const french = {
              title: "Titre",
              status: "published",
              [WITHOUT_REVIEW_KEY]: { reason: "Set up as published" },
              _overwrite: true,
            };
            if (target.kind === "collection") {
              await (
                t.getService("collectionsHandler") as CollectionsHandler
              ).updateEntry(
                {
                  collectionName: doc.slug,
                  entryId: doc.id,
                  overrideAccess: true,
                  locale: "fr",
                },
                french
              );
            } else {
              await t.nextly.updateSingle({
                slug: doc.slug as never,
                data: french,
                locale: "fr",
              } as never);
            }
            const answer = await rest(
              "PATCH",
              `${doc.path}?locale=fr`,
              publisher,
              {
                code: "unreviewed-code",
                status: "published",
                _overwrite: true,
              }
            );
            expect(answer.status).toBe(400);
            expect(refusalText(answer)).toContain('"path":"shared"');
            expect(await visitorSees(doc)).toEqual(live0(target));
          });
        }

        if (!target.translated) {
          it("its pending draft waits for approval before a status-only publish", async () => {
            const doc = await liveDocument(target);
            const held = await rest("PATCH", doc.path, publisher, {
              title: "Held title",
              _overwrite: true,
            });
            expect(held.status).toBe(200);
            const answer = await rest("PATCH", doc.path, publisher, {
              status: "published",
              _overwrite: true,
            });
            expect(answer.status).toBe(400);
            expect(refusalText(answer)).toContain("NOT_APPROVED");
            expect(await visitorSees(doc)).toEqual(live0(target));
          });
        }

        if (target.kind === "collection") {
          it("a batch save by ids that publishes new values is held", async () => {
            const doc = await liveDocument(target);
            const answer = await rest(
              "POST",
              `collections/${doc.slug}/entries/bulk-update`,
              publisher,
              {
                ids: [doc.id],
                data: {
                  title: "Unreviewed title",
                  status: "published",
                  _overwrite: true,
                },
              }
            );
            // A batch answers for each row it refused rather than failing the request.
            expect(refusedRows(answer)).toEqual([doc.id]);
            expect(await visitorSees(doc)).toEqual(live0(target));
          });

          it("a plugin's save inside its transaction that publishes new values is held", async () => {
            const doc = await liveDocument(target);
            // The collection service a plugin writes through, as trusted code by default, on a
            // transaction it holds: such a write has no early answer, only the verdict under the
            // row lock.
            const collections = wrapCollectionsForPlugin(
              t.getService("collectionService") as unknown as CollectionService
            );
            const outcome = await collections
              .withTransaction(tx =>
                collections.updateEntryInTransaction(
                  tx,
                  doc.slug,
                  doc.id,
                  {
                    title: "Unreviewed title",
                    status: "published",
                    _overwrite: true,
                  },
                  { as: "system" }
                )
              )
              .then(
                () => "written",
                (error: { code?: unknown }) => error.code
              );
            expect(outcome).toBe("VALIDATION_ERROR");
            expect(await visitorSees(doc)).toEqual(live0(target));
          });

          it("an update by query that publishes new values is held", async () => {
            const doc = await liveDocument(target);
            const answer = await rest(
              "PATCH",
              `collections/${doc.slug}/entries`,
              publisher,
              {
                where: { id: { equals: doc.id } },
                data: {
                  title: "Unreviewed title",
                  status: "published",
                  _overwrite: true,
                },
              }
            );
            expect(refusedRows(answer)).toEqual([doc.id]);
            expect(await visitorSees(doc)).toEqual(live0(target));
          });
        }
      }
    );
  }
);
