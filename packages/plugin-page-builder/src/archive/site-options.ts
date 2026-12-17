/**
 * The plugin's options table in an archive. Its rows are unrelated, so each
 * is labelled by its name:
 *
 * - the site's own CSS (`site-css` and its `site-css:<n>` parts), which lives
 *   in no collection or Single: settings, so it travels. Its header row also
 *   says who saved it last (`by`, a person): an export that carries no
 *   people leaves that out and keeps the rest of the header;
 * - whether words may have a colour that is not the site's
 *   (`custom-word-colours`), a choice made in Settings: settings, so it
 *   travels;
 * - the starter header and footer the seed made (`starter`) and the marks
 *   that an author's first header or footer filled the default
 *   (`filled-header`, `filled-footer`): they name this site's components, its
 *   layout set and a person to tell, so a backup carries them and an export
 *   never does;
 * - everything else is this site's working state: the markers that its
 *   bindings and address claims were last settled (which, travelling without
 *   what they describe, would make a panel trust what was never checked),
 *   the composition lock, the fonts folder's claim and retired rows.
 *
 * The names are the stores' own (`site-code/site-css-store`,
 * `default-layout/starter-record`, `default-layout/fill-mark`).
 *
 * @module archive/site-options
 */
import type {
  PluginArchiveRowLabel,
  PluginArchiveTable,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "nextly/zod";

import { CUSTOM_WORD_COLOURS_OPTION } from "../custom-word-colours";
import { decodeFillMark, encodeFillMark } from "../default-layout/fill-mark";
import {
  decodeStarterRecord,
  encodeStarterRecord,
  STARTER_OPTION,
} from "../default-layout/starter-record";
import { siteOptions } from "../schema/tables";
import { SITE_CSS_CACHE_PART } from "../site-code/site-css-store";

import { pageById } from "./paging";

/** The row the site's CSS is kept under, and the prefix of its parts. */
const SITE_CSS_OPTION = "site-css";

/** The rows that mark the default's header and footer filled. */
const FILL_MARK_OPTIONS: ReadonlySet<string> = new Set([
  "filled-header",
  "filled-footer",
]);

/** The option rows a backup carries but an export does not: the fill marks,
 * and the choices read the carry granted once. A restored backup lands
 * without that one, and re-running the carry could grant what an
 * administrator took away. */
const BACKUP_ONLY_OPTIONS: ReadonlySet<string> = new Set([
  ...FILL_MARK_OPTIONS,
  "choices-read-carried",
]);

/** What only a backup carries. */
const BACKUP_ONLY: PluginArchiveRowLabel = {
  label: "runtime",
  keptInBackups: true,
};

/** Who saved the site CSS last, in its header row: `user:<id>`. */
const SAVED_BY = "by";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The site CSS header's value without who saved it, the rest of the header
 * kept; a value that names no one is kept as it came.
 */
function withoutSaver(value: unknown): unknown {
  if (typeof value !== "string") return value;
  let header: unknown;
  try {
    header = JSON.parse(value);
  } catch {
    return value;
  }
  if (!isRecord(header) || typeof header[SAVED_BY] !== "string") return value;
  return JSON.stringify({ ...header, [SAVED_BY]: null });
}

/** Whether `name` is the site's CSS, its header row or one of its parts. */
function isSiteCss(name: string): boolean {
  return name === SITE_CSS_OPTION || name.startsWith(`${SITE_CSS_OPTION}:`);
}

/** A row's label, by its name. */
export function siteOptionLabel(name: unknown): PluginArchiveRowLabel {
  if (typeof name !== "string") return "runtime";
  if (isSiteCss(name) || name === CUSTOM_WORD_COLOURS_OPTION) {
    return "settings";
  }
  if (name === STARTER_OPTION || BACKUP_ONLY_OPTIONS.has(name)) {
    return BACKUP_ONLY;
  }
  return "runtime";
}

/** A row as an archive hands it back: outside input. */
const archivedOption = z.object({ name: z.string(), value: z.string() });

type Ids = Parameters<PluginArchiveTable["import"]>[1]["ids"];

/**
 * A row's value with the ids it names given the ids the import gave them:
 * the starter's components, a fill mark's component and the
 * person it is to tell. Anything else, or a value this code did not write,
 * is kept as it came.
 */
function valueHere(name: string, value: string, ids: Ids): string {
  if (name === STARTER_OPTION) {
    const record = decodeStarterRecord(value);
    if (record === null) return value;
    return encodeStarterRecord({
      header: { ...record.header, id: ids.id("components", record.header.id) },
      footer: { ...record.footer, id: ids.id("components", record.footer.id) },
    });
  }
  if (FILL_MARK_OPTIONS.has(name)) {
    const mark = decodeFillMark(value);
    if (mark === null) return value;
    return encodeFillMark({
      component: ids.id("components", mark.component),
      tell: mark.tell === null ? null : ids.id("users", mark.tell),
    });
  }
  return value;
}

/**
 * The options table in an archive. Read a page at a time after the last id
 * it answered; each row leaves as its label lets it. Written back matched by
 * name, the table's one unique key, so a batch written twice leaves what
 * writing it once does. A row whose name is working state is never written
 * over this site's own.
 */
export const siteOptionsTable: PluginArchiveTable = {
  labels: {
    id: "runtime",
    name: "settings",
    value: "settings",
    createdAt: "runtime",
    updatedAt: "runtime",
  },
  rows: { decidedBy: "name", labelFor: siteOptionLabel },
  async export(ctx, { cursor, limit, profile }) {
    const page = await pageById(ctx, siteOptions, cursor, limit);
    if (profile.kind === "backup" || profile.includePersonal) return page;
    return {
      ...page,
      rows: page.rows.map(row =>
        row.name === SITE_CSS_OPTION
          ? { ...row, value: withoutSaver(row.value) }
          : row
      ),
    };
  },
  async import(ctx, { rows, ids }) {
    const columns = ctx.db.table(siteOptions);
    let wroteCss = false;
    for (const raw of rows) {
      const row = archivedOption.parse(raw);
      if (siteOptionLabel(row.name) === "runtime") continue;
      const value = valueHere(row.name, row.value, ids);
      const changed = await ctx.db
        .update(siteOptions, { value })
        .where(eq(columns.name, row.name));
      if (changed === 0) {
        await ctx.db.insert(siteOptions, { name: row.name, value });
      }
      wroteCss ||= isSiteCss(row.name);
    }
    // Every cached page drew the CSS these rows replaced: expired once they
    // are written, with the tag a save of the CSS expires
    // (`site-code/css-route`), so a page read again draws the CSS imported.
    if (wroteCss) await ctx.cache.expire(SITE_CSS_CACHE_PART);
  },
};
