/**
 * Writing a plan: each version in order, published where it may be, put
 * back as it was if a step is refused, and the import recorded.
 */

import {
  getCachedNextly,
  NextlyError,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import {
  refusalAbout,
  refuseDroppedValues,
  refuseIfNotStored,
  seoWith,
} from "../../bulk/route";
import {
  SINGLE_AS_STORED,
  writeSingleSeo,
  type SingleAccess,
} from "../../bulk/singles";
import { writeConnections } from "../../connections/store";
import { isRecord } from "../../plain-values";
import { pageTypeOf } from "../../problems/page-types";
import { putRedirect } from "../../redirects/store";
import { SEO_GROUP } from "../../tab/typed";
import { IMPORT_PARTLY_APPLIED } from "../contract";
import { idText } from "../records";
import type { VersionWrite } from "../versions";

import type { ImportPlan, PlannedPage, Transaction } from "./model";
import { redirectRefusal } from "./redirects";

/** The revision each page was last written at, in each language, as an apply goes. */
export type Revs = Map<string, string | undefined>;

/** Where a page's revision is kept in `Revs`. */
const revKey = (page: PlannedPage) =>
  `${page.type}|${page.id}|${page.locale ?? ""}`;

/** The revision a version's write names: the last one written, else the one read. */
function revFor(revs: Revs, page: PlannedPage): string | undefined {
  return revs.has(revKey(page)) ? revs.get(revKey(page)) : page.rev;
}

/** The version's data a write sends, with `seo` its group. */
function versionData(
  page: PlannedPage,
  seo: Record<string, unknown>,
  rev: string | undefined
): Record<string, unknown> {
  return {
    [SEO_GROUP]: seo,
    // A published page of a type keeping drafts is written naming its state,
    // or the write would be held as a new draft.
    ...(page.write === "live" ? { status: "published" } : {}),
    ...(rev === undefined ? { _overwrite: true } : { _rev: rev }),
  };
}

/** Each page's published version before its draft, so the draft is written last. */
export function inOrder(pages: readonly PlannedPage[]): PlannedPage[] {
  return [...pages].sort(
    (a, b) => Number(a.write === "held") - Number(b.write === "held")
  );
}

/**
 * Write every version's changes that go on `transaction` (a collection's,
 * in the default language) and add every redirect. Any refusal is thrown,
 * which undoes everything written before it.
 */
export async function writeAll(
  transaction: Transaction,
  plan: ImportPlan,
  revs: Revs
): Promise<void> {
  const { ctx, actor } = plan.engine;
  for (const page of inOrder(plan.pages.filter(each => each.inTransaction))) {
    // Written as the actor, in the version's language.
    const as = {
      ...actor.as,
      ...(page.locale === undefined ? {} : { locale: page.locale }),
    };
    try {
      // Over the group as stored, every value the person may not read
      // kept as it was.
      const saved = await ctx.services.collections.updateEntryInTransaction(
        transaction,
        page.type,
        page.id,
        versionData(page, seoWith(page.seo, page.writes), revFor(revs, page)),
        as
      );
      revs.set(
        revKey(page),
        typeof saved._rev === "string" ? saved._rev : undefined
      );
      if (page.write === "held") {
        // A held save's draft can't be read on the transaction, so its
        // answer is judged: a value it doesn't show can't be checked, and
        // is refused rather than reported as imported.
        refuseDroppedValues(saved, page.writes, page.id);
      } else {
        await refuseIfNotStored(
          ctx,
          transaction,
          { type: page.type, id: page.id, locale: page.locale ?? plan.locale },
          page.writes
        );
      }
    } catch (error) {
      throw refusalAbout(publishRefusalAbout(error, page), page.label);
    }
  }
  for (const redirect of plan.redirects) {
    const outcome = await putRedirect(ctx, transaction, {
      locale: redirect.locale,
      source: redirect.source,
      target: redirect.target,
      permanent: redirect.permanent,
      origin: "import",
      addedBy: actor.userId,
    });
    if ("refused" in outcome) throw redirectRefusal(redirect, outcome.refused);
  }
}

/** The Direct API a version written as a step of its own reads back with. */
interface StepReads {
  findByID(args: Record<string, unknown>): Promise<unknown>;
  findSingle(args: Record<string, unknown>): Promise<unknown>;
}

/**
 * Whether a working draft waits beside a published version now: a write of
 * its live row outside the transaction would publish it.
 */
async function draftWaitsNow(page: PlannedPage): Promise<boolean> {
  const api = (await getCachedNextly()) as unknown as StepReads;
  const type = pageTypeOf(page.type);
  const read = {
    ...SINGLE_AS_STORED,
    status: "all",
    depth: 0,
    draft: true,
    ...(page.locale === undefined ? {} : { locale: page.locale }),
  };
  const document: unknown =
    type.kind === "single"
      ? await api.findSingle({
          slug: type.slug,
          createIfMissing: false,
          ...read,
        })
      : await api.findByID({ collection: type.slug, id: page.id, ...read });
  return isRecord(document) && document._isWorkingDraft === true;
}

/** A version as the site stores it, in its own language and form. */
async function storedVersion(page: PlannedPage): Promise<unknown> {
  const api = (await getCachedNextly()) as unknown as StepReads;
  const type = pageTypeOf(page.type);
  const read = {
    ...SINGLE_AS_STORED,
    status: "all",
    depth: 0,
    ...(page.write === "held" ? { draft: true } : {}),
    ...(page.locale === undefined
      ? {}
      : { locale: page.locale, fallbackLocale: false }),
  };
  return type.kind === "single"
    ? api.findSingle({ slug: type.slug, createIfMissing: false, ...read })
    : api.findByID({ collection: type.slug, id: page.id, ...read });
}

/**
 * Write one version with `seo` as its group, as `who` (the actor, or the
 * site putting it back), outside the transaction: a Single's page, or a
 * collection's page in a language other than the default. Answers the
 * revision it was written at.
 */
async function writeVersion(
  plan: ImportPlan,
  page: PlannedPage,
  seo: Record<string, unknown>,
  rev: string | undefined,
  who: "actor" | "site"
): Promise<string | undefined> {
  const { ctx, actor } = plan.engine;
  const type = pageTypeOf(page.type);
  if (type.kind === "single") {
    const access: SingleAccess =
      who === "actor" ? actor.single : SINGLE_AS_STORED;
    return writeSingleSeo(
      type.slug,
      access,
      page.locale,
      seo,
      rev,
      page.write === "live" ? { status: "published" } : {}
    );
  }
  const as = who === "actor" ? actor.as : { as: "system" as const };
  const saved = await ctx.services.collections.updateEntry(
    page.type,
    page.id,
    versionData(page, seo, rev),
    { ...as, ...(page.locale === undefined ? {} : { locale: page.locale }) }
  );
  const next = (saved.item as { _rev?: unknown } | undefined)?._rev;
  return typeof next === "string" ? next : undefined;
}

/** A value as two stored values compare: an image by its id. */
function comparable(value: unknown): string {
  const id = idText(isRecord(value) ? value.id : value);
  return id ?? JSON.stringify(value ?? null);
}

/**
 * The group a step put back writes: the group as stored now, each place
 * that still holds what the import wrote set back to what it held before.
 * A place someone changed since, or the write left out, is left as it is.
 * A save that kept the import's value can't be told apart by value, so a
 * version is put back only while its revision is the import's
 * (`putOneBack`). None where no place holds the import's value.
 */
export function undoneGroup(
  stored: unknown,
  page: PlannedPage
): Record<string, unknown> | undefined {
  const held = heldPlaces(stored, page);
  if (held.length === 0) return undefined;
  const back = Object.fromEntries(
    held.map(name => [name, page.seo[name] ?? null])
  );
  return seoWith(groupOf(stored), back);
}

/** A version's `seo` group as stored, or an empty one. */
function groupOf(stored: unknown): Record<string, unknown> {
  return isRecord(stored) && isRecord(stored[SEO_GROUP])
    ? stored[SEO_GROUP]
    : {};
}

/**
 * The places of a version as stored that still hold what the import wrote
 * there: the ones putting it back would set back, and the ones left holding
 * the import's value where it is not put back.
 */
function heldPlaces(stored: unknown, page: PlannedPage): string[] {
  const now = groupOf(stored);
  return Object.entries(page.writes)
    .filter(([name, value]) => comparable(now[name]) === comparable(value))
    .map(([name]) => name);
}

/**
 * What an import refused part-way throws once its steps were put back:
 * the refusal itself where every one was, else one saying part of it may be
 * in place, the refusal as its cause.
 */
export function refusalAfterUndo(error: unknown, restored: boolean): unknown {
  if (restored) return error;
  return new NextlyError({
    code: IMPORT_PARTLY_APPLIED,
    statusCode: 500,
    publicMessage:
      "The import stopped part-way, and a page it had written could not be put back.",
    logContext: { reason: "seo-import-steps-not-restored" },
    ...(error instanceof Error ? { cause: error } : {}),
  });
}

/**
 * Whether `error` is core's refusal of a publish: its publish gate answers
 * the person in the words of the action it refused ("You can't publish this
 * note."), and nothing else a save refuses is worded so. A field rule that
 * keeps a value out, or the import's own check of what was stored, refuses
 * in other words and is not this.
 */
function refusedPublish(error: unknown): boolean {
  return (
    NextlyError.isCode(error, "FORBIDDEN") &&
    error instanceof NextlyError &&
    error.publicMessage.startsWith("You can't publish ")
  );
}

/**
 * A published version's write refused for want of the publish permission,
 * said as that. Where a type keeps working drafts, a save naming its
 * published state writes the live row, which core lets only someone who may
 * publish the type do; the import writes such a version so, and never as a
 * draft or as the site in its place. Any other refusal is answered as it was.
 */
export function publishRefusalAbout(
  error: unknown,
  page: { write: VersionWrite; label: string }
): unknown {
  if (page.write !== "live" || !refusedPublish(error)) return error;
  return new NextlyError({
    code: "FORBIDDEN",
    statusCode: 403,
    publicMessage: `Importing into the published version of “${page.label}” needs permission to publish it. Nothing was imported.`,
    logContext: { reason: "seo-import-publish-needed" },
    ...(error instanceof Error ? { cause: error } : {}),
  });
}

/** Refusals a save answers before it stores anything. */
const BEFORE_STORING = [
  "STALE_VERSION",
  "VERSION_REQUIRED",
  "CONFLICT",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_ERROR",
  "INVALID_INPUT",
] as const;

/** Whether `error` is a save's refusal made before it stored anything. */
export function refusedBeforeStoring(error: unknown): boolean {
  return BEFORE_STORING.some(code => NextlyError.isCode(error, code));
}

/**
 * A version written as a step of its own, which a later refusal puts back,
 * with the revisions that tell its write apart from a save made after it.
 */
export interface WrittenStep {
  page: PlannedPage;
  /** The revision the write named: the version as it stood before it. */
  from: string | undefined;
  /**
   * The revision the write left the version at, once it answered. Absent
   * where it was refused as it answered, so whether it stored anything, and
   * at which revision, is not known.
   */
  at?: string;
}

/** The versions written as steps, in the order they were written. */
export type Written = WrittenStep[];

/**
 * Write a version outside the transaction as the actor, then read it back
 * as stored and refuse where a value sent was left out. It is noted as
 * written before it is judged, so a refusal puts it back too.
 */
export async function writeStep(
  plan: ImportPlan,
  page: PlannedPage,
  revs: Revs,
  written: Written
): Promise<void> {
  // A draft made since the dry run would be published by this write.
  if (page.write === "live" && (await draftWaitsNow(page))) {
    throw NextlyError.conflict({
      reason: "state",
      message: `A draft of “${page.label}” was saved after the dry run, and importing into its published version now would publish it. Nothing was imported. Do the dry run again.`,
    });
  }
  // Noted before it is made: a save can be stored and still be refused as
  // its answer is drawn, and putting back undoes only what is there. A
  // refusal made before anything is stored takes the note back, so a value
  // someone else saved meanwhile is never undone as if it were the import's.
  // The revision it is written over is noted with it, and the one it leaves
  // once it answers, so putting back can tell the import's write from a
  // save made after it.
  const step: WrittenStep = { page, from: revFor(revs, page) };
  written.push(step);
  let rev: string | undefined;
  try {
    rev = await writeVersion(
      plan,
      page,
      seoWith(page.seo, page.writes),
      step.from,
      "actor"
    );
  } catch (error) {
    if (refusedBeforeStoring(error)) written.pop();
    throw refusalAbout(publishRefusalAbout(error, page), page.label);
  }
  if (rev !== undefined) step.at = rev;
  revs.set(revKey(page), rev);
  refuseDroppedValues(await storedVersion(page), page.writes, page.id);
}

/**
 * Put each version written as a step back as it was stored, newest first,
 * as the site, while it is still at the revision the import left it at.
 * Answers whether every one was put back: a version saved since keeps that
 * save, and is answered as not put back where it still holds a value the
 * import wrote.
 */
export async function putBack(
  plan: ImportPlan,
  written: Written
): Promise<boolean> {
  let restored = true;
  for (const step of [...written].reverse()) {
    const { page } = step;
    try {
      const left = await leftWhereItIs(page);
      if (left !== undefined) {
        plan.engine.ctx.logger.warn(left, {
          type: page.type,
          id: page.id,
          locale: page.locale,
        });
        restored = false;
        continue;
      }
      const kept = await putOneBack(plan, step);
      if (kept.length > 0) {
        // Each place named still holds the import's value, kept so as not
        // to undo the save made since.
        plan.engine.ctx.logger.warn(
          "An imported version was saved since the import wrote it, so it is not put back",
          {
            type: page.type,
            id: page.id,
            locale: page.locale,
            form: page.form,
            fields: kept,
          }
        );
        restored = false;
      }
    } catch (error) {
      // Logged, and answered as not put back, so the refusal says part of
      // the import may be in place rather than that nothing was written.
      plan.engine.ctx.logger.error(
        "An imported version could not be put back",
        {
          error,
          type: page.type,
          id: page.id,
          locale: page.locale,
          form: page.form,
        }
      );
      restored = false;
    }
  }
  return restored;
}

/**
 * Why a written version can't be put back now without changing more than
 * the import did, or none: a draft made since beside a published version
 * (putting its live row back would publish the draft), or a draft
 * published or discarded since (a save now would make a new one).
 */
async function leftWhereItIs(page: PlannedPage): Promise<string | undefined> {
  if (page.write === "live" && (await draftWaitsNow(page))) {
    return "An imported version has a draft waiting now, so it is not put back";
  }
  if (page.write !== "held") return undefined;
  const now = await storedVersion(page);
  return isRecord(now) && now._isWorkingDraft === true
    ? undefined
    : "An imported draft is no longer a draft, so it is not put back";
}

/**
 * Whether a written version is as the import left it, judged by the
 * revision it is at `now`: the one the import's write answered, or, where
 * that write was refused as it answered, the one it was written over (it
 * stored nothing, and nobody saved since). Any other revision may be a save
 * someone else made, so the version is left as it is.
 *
 * A version's revision is the page's own counter and its language's. A step
 * in another language of the same page moves only its language's counter,
 * unless it writes a value kept once for every language, which moves the
 * page's own; then each later step names a revision that is out of date and
 * is refused before it stores anything. So no step of this import, nor
 * putting one back, moves another step's revision, and a step's own answer
 * is the one to compare.
 */
function stillTheImports(step: WrittenStep, now: unknown): boolean {
  const rev = isRecord(now) ? now._rev : undefined;
  if (typeof rev !== "string") return false;
  return step.at !== undefined ? rev === step.at : rev === step.from;
}

/**
 * Put one written version back, read again as stored: only while it is at
 * the revision the import left it at, and only in the places still holding
 * what the import wrote. A save made since moved its revision, and a value
 * it saved may be the same as the import's, so a version saved since is left
 * as it is, never written over. Answers the places left holding the import's
 * value, none where it was put back or nothing of the import's is there.
 */
async function putOneBack(
  plan: ImportPlan,
  step: WrittenStep
): Promise<string[]> {
  const { page } = step;
  const now = await storedVersion(page);
  const back = undoneGroup(now, page);
  // Nothing of the import's is there any more: someone changed every place
  // since, or the write kept none of it.
  if (back === undefined) return [];
  if (!stillTheImports(step, now)) return heldPlaces(now, page);
  const rev = isRecord(now) ? now._rev : undefined;
  await writeVersion(
    plan,
    page,
    back,
    typeof rev === "string" ? rev : undefined,
    "site"
  );
  return [];
}

/**
 * Notes that an import was applied, which the Overview's checklist reads.
 * The import is already committed, so a store that is missing (a run with
 * no plugin settings) or refuses the note leaves it as it is.
 */
export async function recordImport(ctx: PluginContext): Promise<void> {
  if (ctx.settings === undefined) return;
  try {
    await writeConnections(ctx, { importedAt: new Date().toISOString() });
  } catch (error) {
    ctx.logger.warn("The SEO import ran, but could not be noted.", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
