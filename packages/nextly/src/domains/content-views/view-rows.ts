/**
 * What the Content panel's Views have in common: the row each lists, the
 * content types a reader's Views read across, and the position a page hands
 * back to continue from.
 *
 * A View reads only the collections and Singles the reader's Content menu
 * lists (`readContentMenu`): every one they may read, none internal and none
 * hidden from the menu, so a View never reaches a type the panel beside it
 * does not show.
 *
 * @module domains/content-views/view-rows
 * @experimental
 */

import type { z } from "zod";

import { readAccessCaller } from "../../auth/entity-read-access";
import { NextlyError } from "../../errors/nextly-error";
import type { ActivityLogEntry } from "../../services/dashboard/activity-log-service";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { openText, sealText } from "../../shared/lib/sealed-text";
import { readContentMenu } from "../content-menu/content-menu";
import type {
  ContentMenuGroup,
  ContentMenuItem,
} from "../content-menu/content-menu-arrangement";

/** The source a View's log lines name. */
export const CONTENT_VIEWS_SOURCE = "content-views";

/** How many rows a page holds when the request names no limit. */
export const DEFAULT_VIEW_PAGE_SIZE = 25;

/** The most rows one page holds. */
export const MAX_VIEW_PAGE_SIZE = 50;

/**
 * Who saved or changed a document, as the trail recorded them: the actor's
 * id and kind (a person, an API key, ...), the name it recorded, and when the
 * person's identity was erased. The same fields the dashboard's activity rows
 * carry, so the admin names the actor by its one rule for an activity actor.
 *
 * @experimental
 */
export interface ViewChanger {
  userId: string;
  actorType: ActivityLogEntry["actorType"];
  /** The recorded name; null once the person's identity was erased. */
  userName: string | null;
  identityErasedAt: string | null;
}

/**
 * One row of a View: a document the reader may read now, under its heading
 * as they read it, with the instant the View orders by.
 *
 * @experimental
 */
export interface ContentViewRow {
  kind: "collection" | "single";
  /** The collection's or the Single's slug. */
  slug: string;
  /** The entry's id; "" for a Single. */
  entryId: string;
  /** The language the row is about; null for the default or only one. */
  locale: string | null;
  /** The title from its title field, or the Single's label: never an id. */
  title: string;
  /** Its status, for a type with a draft and published lifecycle. */
  status?: string;
  /**
   * The instant the View orders by: the last edit (Drafts), the scheduled
   * time (Scheduled) or the save (Recently edited).
   */
  at: string;
  /** Who edited it last (Drafts) or saved it (Recently edited), when known. */
  by?: ViewChanger | null;
  /** What a scheduled release does to it (Scheduled). */
  action?: "publish" | "unpublish";
  /** The release that carries it, named; null for one scheduled alone. */
  release?: { id: string; title: string } | null;
  /**
   * The schedule this row is (Scheduled): its release member's id. One
   * document may be scheduled by more than one release, alone or in one, so
   * the document alone does not tell two of its rows apart.
   */
  scheduleId?: string;
}

/**
 * A page of a View: its rows, and where the next page starts, present only
 * when there is more.
 *
 * @experimental
 */
export interface ContentViewPage {
  rows: ContentViewRow[];
  next?: string;
  /**
   * Some of what the page reads could not be read (a collection whose read
   * failed), so the page may leave out rows that exist: never "nothing here"
   * where it only could not tell. Absent when everything was read.
   */
  incomplete?: true;
}

/** A trail entry's actor, as a View names it. */
export function changerOf(entry: ActivityLogEntry): ViewChanger {
  return {
    userId: entry.userId,
    actorType: entry.actorType,
    // An erased person's name is never handed on, whatever the row holds.
    userName: entry.identityErasedAt ? null : entry.userName,
    identityErasedAt: entry.identityErasedAt,
  };
}

/**
 * The content types a reader's Views read across, each in slug order so a
 * bounded count reads the same ones every time.
 *
 * @experimental
 */
export interface ViewTypes {
  collections: string[];
  singles: string[];
  /** Of those, the ones with a draft and published lifecycle. */
  draftCollections: string[];
  draftSingles: string[];
}

type MenuRow = Record<string, unknown>;

/** A menu row's slug, when it names one. */
function slugOf(row: MenuRow): string | undefined {
  const slug = row.slug ?? row.name;
  return typeof slug === "string" && slug !== "" ? slug : undefined;
}

/**
 * The slugs of `rows` the menu draws (`drawn`), and of those the ones that
 * keep drafts. What is drawn comes from the arranged menu alone, which leaves
 * out a hidden type and a plugin's types placed outside Content; the rows only
 * say which of those keep drafts.
 */
function typesOf(
  rows: readonly MenuRow[],
  drawn: ReadonlySet<string>
): {
  all: string[];
  drafts: string[];
} {
  const shown = rows.filter(row => {
    const slug = slugOf(row);
    return slug !== undefined && drawn.has(slug);
  });
  const slugs = (kept: readonly MenuRow[]) =>
    kept
      .map(slugOf)
      .filter((slug): slug is string => slug !== undefined)
      .sort();
  return {
    all: slugs(shown),
    drafts: slugs(shown.filter(row => row.status === true)),
  };
}

/**
 * The slugs the arranged menu draws under any heading, by kind, from one
 * pass over its headings.
 */
function drawnByKind(
  groups: readonly ContentMenuGroup[]
): Record<ContentMenuItem["kind"], Set<string>> {
  const drawn = { collection: new Set<string>(), single: new Set<string>() };
  for (const group of groups) {
    for (const item of group.items) drawn[item.kind].add(item.slug);
  }
  return drawn;
}

/**
 * The collections and Singles the reader's Content menu draws, which are the
 * ones every View reads: the menu's own arrangement, so a View never lists a
 * type the panel leaves out.
 *
 * @experimental
 */
export async function viewTypes(caller: ReadCaller): Promise<ViewTypes> {
  const menu = await readContentMenu(readAccessCaller(caller));
  const drawn = drawnByKind(menu.groups);
  const collections = typesOf(menu.collections, drawn.collection);
  const singles = typesOf(menu.singles, drawn.single);
  return {
    collections: collections.all,
    singles: singles.all,
    draftCollections: collections.drafts,
    draftSingles: singles.drafts,
  };
}

/** The use of the install's secret a View's positions are sealed under. */
const POSITION_USE = "nextly content view position";
const POSITION_VERSION = "p1";

/**
 * A page position as the next request hands it back, sealed (`sealed-text`):
 * a position may name a row the reader was not shown (the last row a read
 * returned before a read hook left it out, or the last trail row a walk read
 * past), and one anyone could decode would say that row exists and when it
 * was written. Only this install opens it, and what it opens to is parsed by
 * `schema` rather than trusted, so a position a View never wrote is refused as
 * the caller's mistake.
 */
export function encodePosition(position: unknown): string {
  return `${POSITION_VERSION}.${sealText(POSITION_USE, JSON.stringify(position))}`;
}

/** The JSON `value` opens to, or undefined where it is no sealed position. */
function openedPosition(value: string): unknown {
  const [version, body] = value.split(".");
  if (version !== POSITION_VERSION || !body) return undefined;
  const plain = openText(POSITION_USE, body);
  if (plain === undefined) return undefined;
  try {
    return JSON.parse(plain);
  } catch {
    return undefined;
  }
}

/** {@link encodePosition}'s position, read back through `schema`. */
export function decodePosition<T>(value: string, schema: z.ZodType<T>): T {
  const parsed = openedPosition(value);
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw NextlyError.validation({
      errors: [
        {
          path: "before",
          code: "invalid",
          message: "Not a position this list wrote.",
        },
      ],
    });
  }
  return result.data;
}
