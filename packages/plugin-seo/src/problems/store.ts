/**
 * Where the problem list keeps what its checks found, so the list opens
 * without checking anything and serving a page never runs a check.
 *
 * One row per checked page in each language it is published in (`page`),
 * holding its own problems and the title
 * and description it was checked with, which the list compares across pages
 * when it opens; and one row for the whole site (`meta`): when it was last
 * checked in full, how many pages that read, and whether a change since can
 * have altered another page's result.
 *
 * @module problems/store
 */
import { createHash } from "node:crypto";

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  checkbox,
  defineCollection,
  json,
  number,
  text,
  textarea,
  type CollectionConfig,
} from "nextly/config";

import { isRecord, textOf } from "../plain-values";

import type { Problem, ProblemSubject } from "./contract";
import type { PageLinks } from "./link-graph";
import { rowUnchanged } from "./row-change";

export const PROBLEMS_SLUG = "nx_seo_problems";

/** The collection the list's rows are kept in. */
export function problemsCollection(): CollectionConfig {
  return defineCollection({
    slug: PROBLEMS_SLUG,
    labels: { singular: "SEO check", plural: "SEO checks" },
    // Bookkeeping the plugin keeps, never authored.
    internal: true,
    // Every text value here is the plugin's own bookkeeping (keys, ids, languages,
    // paths, states, actors), never translated: each says `localized: false`, so its
    // column stays on the main table, where a lookup by it finds it in every language.
    fields: [
      // A hash of the page's type and id, or of the site's own row: the one
      // unique column, which keeps a page to one row however two checks of
      // it race.
      text({
        name: "rowKey",
        localized: false,
        label: "Row key",
        required: true,
        unique: true,
      }),
      text({
        name: "kind",
        localized: false,
        label: "Kind",
        required: true,
        index: true,
      }),
      text({
        name: "holderCollection",
        localized: false,
        label: "Holder collection",
        index: true,
      }),
      // Indexed with the collection, since a page's every language is read
      // together.
      text({
        name: "holderId",
        localized: false,
        label: "Holder id",
        index: true,
      }),
      text({ name: "locale", localized: false, label: "Language" }),
      // Long text: a title or address of any length fits on every dialect.
      textarea({ name: "label", localized: false, label: "Label" }),
      textarea({ name: "path", localized: false, label: "Path" }),
      textarea({ name: "title", localized: false, label: "Title" }),
      textarea({ name: "description", localized: false, label: "Description" }),
      json({ name: "problems", label: "Problems" }),
      // The pages the page's content links to, and whether it is listed and
      // its language's home, for the site's link counts and orphan pages.
      json({ name: "links", label: "Links" }),
      // On a page's row, when a check last found this page changed; on the
      // site's row, when the site was last checked in full. ISO text, which
      // orders and compares alike on every dialect.
      text({ name: "checkedAt", localized: false, label: "Checked at" }),
      checkbox({ name: "outOfDate", label: "Out of date" }),
      // When the full check was last marked out of date, as ISO text.
      text({
        name: "markedAt",
        localized: false,
        label: "Marked out of date at",
      }),
      number({ name: "pagesChecked", label: "Pages checked" }),
    ],
    access: {
      // Constants rather than bare `false`: access rules are validated as
      // callables. The plugin's own writes run as the system, which these do
      // not apply to; they close the wire API, since the rows name every
      // public page and what is wrong with it.
      create: () => false,
      update: () => false,
      delete: () => false,
      read: () => false,
    },
    // Every write would otherwise reach a site's `entry.*` webhooks.
    webhooks: false,
    admin: {
      description:
        "What the SEO checks found on each page. Maintained automatically.",
    },
  });
}

/** The list's collection as this site has it, renamed or not. */
function problemsSlug(ctx: PluginContext): string {
  return ctx.self.collections[PROBLEMS_SLUG] ?? PROBLEMS_SLUG;
}

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** The key of a page's row in one language. */
export const pageKey = (type: string, id: string, locale: string): string =>
  sha256(`page:${type}:${id}:${locale}`);

/** The key of the site's own row. */
const META_KEY = sha256("meta:site-check");

/** How many rows one read takes. */
const READ_PAGE = 100;

/** A page in one language, as its last check left it. */
export interface PageRow {
  subject: ProblemSubject & { type: string; id: string };
  /** The language this version of the page is in. */
  locale: string;
  title?: string;
  description?: string;
  problems: Problem[];
  /** What its links reach; none on a row kept before links were read. */
  links?: PageLinks;
  /**
   * When a check last found this page changed, as ISO text: a check that
   * finds it as it was leaves the row alone. Not when it was last checked,
   * which the site's row says for the whole site.
   */
  checkedAt: string;
}

/** The site's own row: the last full check. */
export interface SiteCheck {
  /** When the site was last checked in full, as ISO text. */
  checkedAt?: string;
  pagesChecked: number;
  outOfDate: boolean;
  /** What the full check found that belongs to no page, such as a redirect chain. */
  problems: Problem[];
}

/** The problems a row holds; none where what is stored is not a list. */
function problemsOf(value: unknown): Problem[] {
  const parsed: unknown =
    typeof value === "string"
      ? (() => {
          try {
            return JSON.parse(value) as unknown;
          } catch {
            return undefined;
          }
        })()
      : value;
  return Array.isArray(parsed)
    ? parsed.filter(
        (item): item is Problem =>
          isRecord(item) &&
          typeof item.kind === "string" &&
          isRecord(item.subject) &&
          isRecord(item.fix)
      )
    : [];
}

/**
 * The links a row keeps, read back: none where nothing well formed is kept,
 * such as on a row kept before links were read, so its page is left out of
 * the counts rather than counted as linking nowhere.
 */
function linksOf(value: unknown): PageLinks | undefined {
  const parsed: unknown =
    typeof value === "string"
      ? (() => {
          try {
            return JSON.parse(value) as unknown;
          } catch {
            return undefined;
          }
        })()
      : value;
  if (!isRecord(parsed) || !Array.isArray(parsed.to)) return undefined;
  if (typeof parsed.listed !== "boolean" || typeof parsed.home !== "boolean") {
    return undefined;
  }
  return {
    to: parsed.to.filter((each): each is string => typeof each === "string"),
    listed: parsed.listed,
    home: parsed.home,
  };
}

/** A stored page row, read back. */
function pageRowOf(row: Record<string, unknown>): PageRow | undefined {
  const type = textOf(row.holderCollection);
  const id = textOf(row.holderId);
  if (type === undefined || id === undefined) return undefined;
  const path = textOf(row.path);
  const title = textOf(row.title);
  const description = textOf(row.description);
  const links = linksOf(row.links);
  return {
    subject: {
      type,
      id,
      label: textOf(row.label) ?? id,
      ...(path === undefined ? {} : { detail: path }),
    },
    locale: textOf(row.locale) ?? "",
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    problems: problemsOf(row.problems),
    ...(links === undefined ? {} : { links }),
    checkedAt: textOf(row.checkedAt) ?? "",
  };
}

/** The row stored under `key`, with its id. */
async function rowAt(
  ctx: PluginContext,
  key: string
): Promise<Record<string, unknown> | undefined> {
  const { data } = await ctx.services.ownCollections.listEntries(
    problemsSlug(ctx),
    {
      where: { rowKey: { equals: key } },
      pagination: { limit: 1, page: 1 },
      depth: 0,
    }
  );
  const [row] = data as unknown[];
  return isRecord(row) ? row : undefined;
}

/**
 * Each page row read back as it is stored, with its id: a check finding the
 * page as it was leaves the row alone, and one writing it again does not
 * look it up a second time.
 */
const storedRows = new WeakMap<PageRow, Record<string, unknown>>();

/**
 * Write `fields` to the row `key`, made where it is not there yet. A row
 * another check made a moment before is written over, rather than refused.
 * `knownId` is the row's id where it was read already: one removed since is
 * looked up again.
 */
async function writeRow(
  ctx: PluginContext,
  key: string,
  fields: Record<string, unknown>,
  knownId?: string
): Promise<void> {
  const slug = problemsSlug(ctx);
  if (knownId !== undefined) {
    try {
      await ctx.services.collections.updateEntry(
        slug,
        knownId,
        {
          ...fields,
          _overwrite: true,
        },
        { as: "system" }
      );
      return;
    } catch (error) {
      if (!NextlyError.isCode(error, "NOT_FOUND")) throw error;
    }
  }
  const existing = await rowAt(ctx, key);
  if (existing === undefined) {
    try {
      await ctx.services.collections.createEntry(
        slug,
        {
          rowKey: key,
          // The row's own slug is its key, given rather than left to Nextly
          // to make from the page's title. A made slug is unique only by a
          // check before the insert, so pages titled alike, checked at once,
          // were each given the same slug and all but one refused; the key
          // is one per page and language, so only two writes for one row
          // ever meet, and the one that loses changes the row the other
          // made, below.
          slug: key,
          ...fields,
        },
        { as: "system" }
      );
      return;
    } catch (error) {
      if (!NextlyError.isCode(error, "DUPLICATE")) throw error;
    }
  }
  const row = existing ?? (await rowAt(ctx, key));
  if (row === undefined) return;
  await ctx.services.collections.updateEntry(
    slug,
    String(row.id),
    {
      ...fields,
      _overwrite: true,
    },
    { as: "system" }
  );
}

/**
 * Keep what one page's check found. `previous` is the page's row in the
 * same language as it was read before the check, where it was: the row
 * written over. Where the check found everything but the time as `previous`
 * holds it, the row is left as it is, so a page row's `checkedAt` says when
 * a check last found the page changed. The site's own row records every
 * full check.
 */
export async function savePage(
  ctx: PluginContext,
  row: PageRow,
  previous?: PageRow
): Promise<void> {
  const { subject } = row;
  const key = pageKey(subject.type, subject.id, row.locale);
  const stored =
    previous !== undefined &&
    pageKey(previous.subject.type, previous.subject.id, previous.locale) === key
      ? storedRows.get(previous)
      : undefined;
  const fields = {
    kind: "page",
    holderCollection: subject.type,
    holderId: subject.id,
    locale: row.locale,
    label: subject.label,
    path: subject.detail ?? null,
    title: row.title ?? null,
    description: row.description ?? null,
    problems: row.problems,
    links: row.links ?? null,
    checkedAt: row.checkedAt,
  };
  if (stored !== undefined && rowUnchanged(fields, stored)) return;
  await writeRow(
    ctx,
    key,
    fields,
    stored === undefined ? undefined : String(stored.id)
  );
}

/** Forget a page in one language: it is gone, or no longer public there. */
export async function removePage(
  ctx: PluginContext,
  row: Pick<PageRow, "subject" | "locale">
): Promise<void> {
  const found = await rowAt(
    ctx,
    pageKey(row.subject.type, row.subject.id, row.locale)
  );
  if (found === undefined) return;
  try {
    await ctx.services.collections.deleteEntry(
      problemsSlug(ctx),
      String(found.id),
      { as: "system" }
    );
  } catch (error) {
    // Another check removed it first.
    if (!NextlyError.isCode(error, "NOT_FOUND")) throw error;
  }
}

/**
 * A stored page row read back, filed under its page in `byId`, with the row
 * as stored kept for comparing with and writing it again. Anything else is
 * passed over.
 */
function fileRow(byId: Map<string, PageRow[]>, item: unknown): void {
  if (!isRecord(item)) return;
  const row = pageRowOf(item);
  if (row === undefined) return;
  const { id } = item;
  if (typeof id === "string" || typeof id === "number") {
    storedRows.set(row, item);
  }
  const rows = byId.get(row.subject.id) ?? [];
  rows.push(row);
  byId.set(row.subject.id, rows);
}

/**
 * The rows of each of `ids`, pages of `type`, one for each language it was
 * checked in, read together in pages of {@link READ_PAGE}.
 */
export async function readVersionsOf(
  ctx: PluginContext,
  type: string,
  ids: readonly string[]
): Promise<Map<string, PageRow[]>> {
  const byId = new Map<string, PageRow[]>();
  if (ids.length === 0) return byId;
  for (let page = 1; ; page++) {
    const { data } = await ctx.services.ownCollections.listEntries(
      problemsSlug(ctx),
      {
        where: {
          and: [
            { kind: { equals: "page" } },
            { holderCollection: { equals: type } },
            { holderId: { in: [...ids] } },
          ],
        },
        sort: { field: "rowKey", direction: "asc" },
        pagination: { limit: READ_PAGE, page },
        depth: 0,
      }
    );
    const found = data as unknown[];
    for (const item of found) fileRow(byId, item);
    if (found.length < READ_PAGE) return byId;
  }
}

/** The rows of the page `id` of `type`, one for each language it was checked in. */
export async function readVersions(
  ctx: PluginContext,
  type: string,
  id: string
): Promise<PageRow[]> {
  return (await readVersionsOf(ctx, type, [id])).get(id) ?? [];
}

/** Every page row, in pages of {@link READ_PAGE}. */
export async function readPages(ctx: PluginContext): Promise<PageRow[]> {
  const rows: PageRow[] = [];
  for (let page = 1; ; page++) {
    const { data } = await ctx.services.ownCollections.listEntries(
      problemsSlug(ctx),
      {
        where: { kind: { equals: "page" } },
        pagination: { limit: READ_PAGE, page },
        sort: { field: "rowKey", direction: "asc" },
        depth: 0,
      }
    );
    const found = data as unknown[];
    for (const item of found) {
      const row = isRecord(item) ? pageRowOf(item) : undefined;
      if (row !== undefined) rows.push(row);
    }
    if (found.length < READ_PAGE) return rows;
  }
}

/** The site's own row; a site never checked in full has an empty one. */
export async function readSiteCheck(ctx: PluginContext): Promise<SiteCheck> {
  const row = await rowAt(ctx, META_KEY);
  const checkedAt = textOf(row?.checkedAt);
  return {
    ...(checkedAt === undefined ? {} : { checkedAt }),
    pagesChecked: typeof row?.pagesChecked === "number" ? row.pagesChecked : 0,
    outOfDate: row?.outOfDate === true,
    problems: problemsOf(row?.problems),
  };
}

/** Record a full check, which brings the list up to date. */
export async function saveSiteCheck(
  ctx: PluginContext,
  check: {
    /** When the check began, as ISO text. */
    startedAt: string;
    checkedAt: string;
    pagesChecked: number;
    problems: Problem[];
  }
): Promise<void> {
  await writeRow(ctx, META_KEY, {
    kind: "meta",
    checkedAt: check.checkedAt,
    pagesChecked: check.pagesChecked,
    problems: check.problems,
    outOfDate: false,
  });
  // A change marked while the check ran can have altered a result the check
  // had already read, so the mark stands. Read after the write: a mark made
  // after this read writes its own after ours.
  const row = await rowAt(ctx, META_KEY);
  const markedAt = textOf(row?.markedAt);
  if (
    row !== undefined &&
    markedAt !== undefined &&
    markedAt >= check.startedAt
  ) {
    await ctx.services.collections.updateEntry(
      problemsSlug(ctx),
      String(row.id),
      { outOfDate: true, _overwrite: true },
      { as: "system" }
    );
  }
}

/**
 * Say the last full check may no longer hold: a change can have altered
 * another page's result. Nothing to say before the first full check.
 */
export async function markOutOfDate(ctx: PluginContext): Promise<void> {
  const row = await rowAt(ctx, META_KEY);
  if (row === undefined) return;
  // Written every time, so a full check under way can tell a mark made
  // while it ran (see `saveSiteCheck`).
  await ctx.services.collections.updateEntry(
    problemsSlug(ctx),
    String(row.id),
    {
      outOfDate: true,
      markedAt: new Date().toISOString(),
      _overwrite: true,
    },
    { as: "system" }
  );
}
