/**
 * The "Bindings to fix" alert: one open alert in the Inbox for each person
 * who may edit pages, while the report finds broken bindings they may see.
 *
 * The Inbox belongs to core and the kind to this plugin. Core decides who
 * receives it (the kind's audience, editing pages), keeps read state and
 * marks it fixed; this file says what it says, and the report's pass records
 * or fixes it once it has counted.
 *
 * Each person is told their own count, never the site's: the stored snapshot
 * is the same for everyone and says no number, and `readable` gives each
 * reader the bindings they may see, read as them by the one count the
 * dashboard's card and Needs attention line also read (`bindingsVisibleTo`),
 * so the three never disagree. `visible` hides the alert from a person whose
 * count is 0 at once, before the next pass fixes it. Both read for the person
 * through `noticeReaderFor`, the reader core's own notices use, so a field
 * rule reading a claim of the user is honoured and nobody is counted for a
 * page they may not read.
 *
 * @module bindings-report/alert
 */
import {
  defineNoticeKind,
  noticeReaderFor,
  type NoticeKind,
  type PluginContext,
  type PluginDefinition,
  type PluginRouteIdentity,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { PAGES_SLUG } from "../collections/pages";

import { BINDINGS_TO_FIX_PAGE_HREF } from "./contract";
import type { StoredDocumentReport } from "./store";

/** The kind's key, in this plugin's own namespace. */
export const BINDINGS_TO_FIX_KIND_KEY =
  "nextlyhq-plugin-page-builder.bindings-to-fix";

/**
 * What the alert is about: the site's report, one for the whole site, so each
 * person has one alert however many pages are broken.
 */
export const BINDINGS_TO_FIX_SUBJECT = "bindings-report";

/**
 * Which occurrence an alert records: always the same, so each person has one
 * alert, written again on every pass without a second.
 */
export const BINDINGS_TO_FIX_OCCURRENCE = "standing";

/**
 * What an alert says: the number of bindings to fix the person reading it may
 * see. Stored as 0 for everyone, which says no number; each reader is given
 * their own by `readable`.
 */
interface BindingsToFixData {
  count: number;
}

// Typed by the interface above, so the published declarations name the data
// without reading the schema, and the two cannot drift apart.
const bindingsToFixData: z.ZodType<BindingsToFixData> = z.object({
  count: z.number().int().min(0),
});

/**
 * The snapshot every alert stores: the same for everyone and on every pass,
 * on every server and after a restart, so a repeat is always identical and
 * core leaves it as it is.
 */
const STORED: BindingsToFixData = { count: 0 };

/** What an alert says, for the count the reader may see. */
export function bindingsToFixWords(data: BindingsToFixData): {
  title: string;
} {
  if (data.count === 1)
    return { title: "1 binding to fix in the Page Builder" };
  if (data.count > 1) {
    return { title: `${data.count} bindings to fix in the Page Builder` };
  }
  return { title: "Bindings to fix in the Page Builder" };
}

/** How many broken bindings the person read as may see. */
export type BindingsVisibleTo = (
  user: PluginRouteIdentity["user"]
) => Promise<number>;

/**
 * The kind, as this plugin declares it: the SDK's declaration, narrowed to
 * the alert that `ctx.notices.record` and `resolve` take.
 */
export type BindingsToFixKind = Extract<
  NoticeKind<BindingsToFixData>,
  { intent: "operational" }
>;

/** The count of the person with this id, or 0 for an account told nothing. */
async function countFor(
  userId: string,
  visible: BindingsVisibleTo
): Promise<number> {
  const reader = await noticeReaderFor(userId);
  return reader === null ? 0 : visible(reader.user);
}

function buildKind(
  pagesSlug: string,
  visible: BindingsVisibleTo
): BindingsToFixKind {
  return defineNoticeKind({
    key: BINDINGS_TO_FIX_KIND_KEY,
    intent: "operational",
    label: "Bindings to fix in the Page Builder",
    subjectType: "page-builder-report",
    data: bindingsToFixData,
    render: data => bindingsToFixWords(data),
    // The report's Checks page, which lists each broken binding the reader
    // may see.
    link: ids =>
      Promise.resolve(
        new Map(ids.map(id => [id, BINDINGS_TO_FIX_PAGE_HREF] as const))
      ),
    // Each reader's own count: none of the alert's text for a person who may
    // see no broken binding, or whose account is gone.
    readable: async (userId, notices) => {
      const count = await countFor(userId, visible);
      return new Map(
        count > 0 ? notices.map(each => [each.id, { count }] as const) : []
      );
    },
    // Shown only while the reader may see at least one, so a person whose
    // last binding was fixed stops seeing it at once, before the next pass
    // fixes the alert.
    visible: async userId => (await countFor(userId, visible)) > 0,
    // The people who may edit pages, as the dashboard's card and line are
    // for: named by the pages collection as this site installed it.
    audience: { action: "update", resource: pagesSlug },
    // In the app, and no email unless a person turns it on.
    channels: { inApp: true, email: false },
  });
}

/**
 * One kind per count and pages collection, so the kind a site declares and
 * the one its pass records with are the same.
 */
const kinds = new WeakMap<BindingsVisibleTo, Map<string, BindingsToFixKind>>();

/**
 * The "Bindings to fix" kind, counting with `visible`, for the pages
 * collection named `pagesSlug`: the plugin's own, or the name a host's
 * `.rename()` gave it.
 */
export function bindingsToFixKind(
  visible: BindingsVisibleTo,
  pagesSlug: string = PAGES_SLUG
): BindingsToFixKind {
  const bySlug = kinds.get(visible) ?? new Map<string, BindingsToFixKind>();
  kinds.set(visible, bySlug);
  const held = bySlug.get(pagesSlug);
  if (held !== undefined) return held;
  const kind = buildKind(pagesSlug, visible);
  bySlug.set(pagesSlug, kind);
  return kind;
}

/** How many rows the report holds, whoever may read them. */
function rowsIn(stored: readonly StoredDocumentReport[]): number {
  return stored.reduce((sum, entry) => sum + entry.rows.length, 0);
}

/** Where the pass records and fixes the alert: the plugin's own Inbox items. */
export type BindingsToFixRecorder = Pick<
  NonNullable<PluginContext["notices"]>,
  "record" | "resolve"
>;

/**
 * Record the alert while the report holds any broken binding, and fix it once
 * it holds none. Recorded again on every pass, as the same occurrence with the
 * same snapshot, so a repeat is identical wherever and whenever it is written:
 * core keeps one open alert per person and changes nothing, and a person who
 * may now edit pages receives it on the next pass. Asked to `reopen`, so a
 * problem that comes back after the alert was fixed opens it again. Who sees
 * it, and with which count, `visible` and `readable` decide for each reader.
 */
export async function reportBindingsToFix(
  notices: BindingsToFixRecorder,
  kind: BindingsToFixKind,
  stored: readonly StoredDocumentReport[]
): Promise<void> {
  if (rowsIn(stored) > 0) {
    await notices.record(kind, {
      subjectId: BINDINGS_TO_FIX_SUBJECT,
      occurrence: BINDINGS_TO_FIX_OCCURRENCE,
      data: STORED,
      onRepeat: "reopen",
    });
    return;
  }
  await notices.resolve(kind, { subjectId: BINDINGS_TO_FIX_SUBJECT });
}

/**
 * The name `.rename()` gave one of the plugin's declared collections, as core
 * reads it: the map's own entry for that slug, or the slug unchanged.
 */
function renamedSlug(
  renameMap: Readonly<Record<string, string>> | undefined,
  declared: string
): string {
  const map = renameMap ?? {};
  return Object.prototype.hasOwnProperty.call(map, declared)
    ? (map[declared] ?? declared)
    : declared;
}

/**
 * `plugin`, whose `.rename()` also renames the pages collection its alert is
 * addressed by. Core takes a kind's audience as written and checks it
 * against the renamed collections at startup, so a kind still naming the
 * declared collection would stop a renamed site from starting.
 */
export function withRenamedBindingsAlert<P extends PluginDefinition>(
  plugin: P,
  visible: BindingsVisibleTo
): P {
  const rename = plugin.rename;
  if (rename === undefined) return plugin;
  return {
    ...plugin,
    rename: map => {
      const renamed = rename(map);
      const kind = bindingsToFixKind(
        visible,
        renamedSlug(renamed.renameMap, PAGES_SLUG)
      );
      const notices = (renamed.contributes?.notices ?? []).map(each =>
        each.key === BINDINGS_TO_FIX_KIND_KEY ? kind : each
      );
      return withRenamedBindingsAlert(
        { ...renamed, contributes: { ...renamed.contributes, notices } },
        visible
      );
    },
  };
}
