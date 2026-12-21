/**
 * An import worked out and, once confirmed, applied.
 *
 * Working it out reads every version of each page (`import/versions`): each
 * language its type is translated into, what is published there and the
 * working draft waiting beside it. It matches each of the source's records
 * to versions here, and decides each version's new `seo` values on its own,
 * changing nothing: that is the dry run. A value is written only into an
 * empty place: a value a person already typed here, in that version, is
 * kept, and one the same as what the version would show automatically is
 * left automatic, so a later change to a pattern still reaches it. The
 * plugin's own group, as an earlier version of the plugin stored it, is the
 * one case that rewrites typed values, and only those the same as the
 * automatic one, which become automatic.
 *
 * Applying works the import out again and refuses unless it is exactly the
 * one the dry run showed (`plan`, a digest of every change and each
 * version's revision), then writes every version of a collection's page in
 * the default language, and adds every redirect, in one transaction: in
 * full, or, where anything is refused part-way, not at all. A Single's page,
 * a page in another language, and the working draft of a type that is not
 * translated are each written first, as a step of its own, read back as
 * stored, and put back as it was where any later step is refused.
 *
 * The engine holds no request and draws nothing: `planImport(engine, args)`
 * and `applyImport(plan)` take the site's context and who the import is made
 * as (`import/actor`), so the admin's import panel and a command run on the
 * server take the same path. A plan reports, for each page and each record
 * passed over, what it would set, what is the same as automatic, what a
 * person already typed and keeps, and why a record is skipped. Run again
 * after an apply, it sets nothing: every place it filled is filled.
 *
 * @module import/plan
 */

// The planning and the writing live in `./plan/`, one module per area; this
// file keeps the two entry points, `planImport` and `applyImport`, and
// re-exports what it always exported.

import { productionAddressesOf } from "../canonical";
import { recheckSaved } from "../problems/check";
import { SEO_GROUP } from "../tab/typed";

import type { Revs, Written } from "./plan/apply";
import {
  inOrder,
  writeStep,
  writeAll,
  refusalAfterUndo,
  putBack,
  recordImport,
} from "./plan/apply";
import {
  sourceTypes,
  readableTypes,
  mappingOf,
  writableOf,
} from "./plan/content-types";
import type { Tally } from "./plan/decisions";
import { tidyOwn, decide } from "./plan/decisions";
import { matchRecords, matcher } from "./plan/matching";
import type { ImportEngine, PlanImportArgs, ImportPlan } from "./plan/model";
import {
  placeRedirects,
  SITE_ORIGIN,
  refusedRedirects,
} from "./plan/redirects";
import {
  unreadableOf,
  warningsOf,
  leftOutWarnings,
  linesOf,
  pagesIn,
  reportOf,
  planDigest,
} from "./plan/report";
import { parsedSource, templatesOf, imageUrls, mediaIds } from "./plan/source";
import type { TemplateValues } from "./records";
import { everyVersion, pageKey } from "./versions";

export type {
  ImportSetup,
  PlannedPage,
  ImportEngine,
  PlanImportArgs,
  ImportPlan,
} from "./plan/model";

export {
  typesWithOwnSeo,
  declaresOldGroups,
  importGroups,
} from "./plan/content-types";

export { mediaIdOf } from "./plan/source";

export { matcher } from "./plan/matching";

export { SKIPPED } from "./plan/report";

export {
  undoneGroup,
  refusalAfterUndo,
  publishRefusalAbout,
  refusedBeforeStoring,
} from "./plan/apply";

/**
 * The import `args` asks for, worked out and changing nothing: what each
 * version of each page would be set to, what each is left as and why, and
 * the redirects it adds. `applyImport` writes exactly this.
 */
export async function planImport(
  engine: ImportEngine,
  args: PlanImportArgs
): Promise<ImportPlan> {
  const { ctx, actor, setup } = engine;
  const locale = args.locale;
  const rules = await setup.readRules(ctx, locale);
  const { source } = args;
  const types = await sourceTypes(
    ctx,
    await readableTypes(engine, args.types),
    source
  );
  // Every language of every page, published and waiting as a draft.
  const versions = await everyVersion(ctx, actor, types, language =>
    setup.readRules(ctx, language)
  );
  const defaultLanguage =
    locale ?? (await ctx.publicAddresses.defaultLanguage());
  const mapping = await mappingOf(ctx, args, types, versions);
  const parsed = parsedSource(source, mapping, versions, defaultLanguage);
  const own = source.kind === "group" && source.field === SEO_GROUP;
  const templates = templatesOf(rules);
  // A template is filled in with the matched version's own language's rules.
  const templatesBy = new Map<string | undefined, TemplateValues>();
  for (const language of new Set(versions.map(each => each.locale))) {
    templatesBy.set(
      language,
      language === undefined
        ? templates
        : templatesOf(await setup.readRules(ctx, language))
    );
  }
  const origins = productionAddressesOf(rules.productionAddresses);
  // Images are looked for only by someone who may read the media library,
  // so the import says nothing about files they may not see.
  const urls = imageUrls(parsed.records);
  const mayReadMedia = actor.mayReadMedia;
  const images = mayReadMedia
    ? await mediaIds(ctx, urls)
    : new Map<string, string>();
  const tally: Tally = {
    same: 0,
    kept: 0,
    unfilled: 0,
    missingImages: 0,
    elsewhere: 0,
    unusableCanonicals: 0,
  };
  const matched = matchRecords(
    parsed.records,
    matcher(versions, await ctx.publicAddresses.defaultLanguage()),
    (record, version) =>
      own
        ? tidyOwn(version, tally)
        : decide(
            record,
            version,
            templatesBy.get(version.locale) ?? templates,
            images,
            tally,
            origins,
            unreadableOf(version),
            args.includeNeverServed === true
          )
  );
  const wanting = matched.planned.filter(page => page.places.length > 0);
  const waiting = wanting.filter(page => page.leftOut !== undefined);
  const { writable: changing, refused: notYours } = await writableOf(
    engine,
    wanting.filter(page => page.leftOut === undefined)
  );
  // Not looked for, so not said to be missing from the library either.
  if (!mayReadMedia) tally.missingImages = 0;
  const warnings = [...parsed.warnings, ...warningsOf(matched.skipped, tally)];
  if (!mayReadMedia && urls.length > 0) {
    warnings.push(
      "You may not read the media library, so the share images in the file can't be matched to it."
    );
  }
  warnings.push(...leftOutWarnings(notYours, waiting));
  const placed = await placeRedirects(
    ctx,
    matched.redirects,
    origins[0] ?? SITE_ORIGIN,
    defaultLanguage
  );
  warnings.push(...placed.warnings);
  const refused = await refusedRedirects(ctx, placed.redirects);
  for (const [redirect, why] of refused) {
    warnings.push(`The redirect from ${redirect.source} is left out: ${why}`);
  }
  const kept = placed.redirects.filter(redirect => !refused.has(redirect));
  return {
    pages: changing,
    redirects: kept,
    locale: defaultLanguage,
    engine,
    args,
    body: {
      checked:
        source.kind === "group"
          ? new Set(versions.map(pageKey)).size
          : parsed.records.length,
      fromFile: source.kind !== "group",
      held: parsed.records.filter(
        record => Object.keys(record.values).length > 0
      ).length,
      lines: linesOf(changing, parsed.from),
      pages: pagesIn(changing),
      versions: changing.length,
      same: tally.same,
      kept: tally.kept,
      // Counted from the versions' own decisions, the list the report shows.
      neverServed: matched.planned.reduce(
        (sum, page) => sum + page.neverServed.length,
        0
      ),
      redirects: kept.length,
      left: parsed.left,
      warnings,
      documents: reportOf(matched.planned, matched.skipped, {
        refused: notYours,
        waiting,
      }),
      plan: planDigest(locale, changing, kept),
    },
  };
}

/**
 * Write what `plan` worked out, in full or not at all: every version of a
 * collection's page in the default language, and every redirect, in one
 * transaction; each Single's page, each page in another language and the
 * working draft of a type that is not translated as a step of its own
 * before it, read back as stored and put back as it was where any later
 * write is refused.
 * Each write names the revision its page was read at, so a page changed
 * since the plan is refused rather than written over. Applied again, a plan worked out again sets nothing: every place it
 * filled is filled.
 */
export async function applyImport(
  plan: ImportPlan
): Promise<{ pages: number; redirects: number }> {
  const { ctx, setup } = plan.engine;
  for (const type of new Set(
    plan.pages.filter(page => page.inTransaction).map(page => page.type)
  )) {
    await ctx.services.collections.warmLocalizedReadiness(type);
  }
  const revs: Revs = new Map();
  const written: Written = [];
  try {
    for (const page of inOrder(
      plan.pages.filter(each => !each.inTransaction)
    )) {
      await writeStep(plan, page, revs, written);
    }
    // A conflict retries the transaction's work from the start, so each
    // attempt starts from the revisions the steps left.
    const before = new Map(revs);
    await ctx.services.collections.withTransaction(transaction =>
      writeAll(transaction, plan, new Map(before))
    );
  } catch (error) {
    throw refusalAfterUndo(error, await putBack(plan, written));
  }
  // Committed: each changed page is checked again for the problem list.
  const pages = new Map(plan.pages.map(page => [pageKey(page), page]));
  for (const page of pages.values()) {
    recheckSaved(ctx, setup.checks, page.type, page.id);
  }
  await recordImport(ctx);
  return { pages: pages.size, redirects: plan.redirects.length };
}
