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
import { readContentMenu } from "../content-menu/content-menu";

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

/** Whether a menu row is hidden from the admin's menus. */
function hiddenFromMenu(row: MenuRow): boolean {
  const admin = row.admin;
  return (
    typeof admin === "object" &&
    admin !== null &&
    (admin as { hidden?: unknown }).hidden === true
  );
}

/** The slugs of `rows` a View reads, and of those the ones that keep drafts. */
function typesOf(rows: readonly MenuRow[]): {
  all: string[];
  drafts: string[];
} {
  const shown = rows.filter(row => !hiddenFromMenu(row));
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
 * The collections and Singles the reader's Content menu lists, which are the
 * ones every View reads.
 *
 * @experimental
 */
export async function viewTypes(caller: ReadCaller): Promise<ViewTypes> {
  const menu = await readContentMenu(readAccessCaller(caller));
  const collections = typesOf(menu.collections);
  const singles = typesOf(menu.singles);
  return {
    collections: collections.all,
    singles: singles.all,
    draftCollections: collections.drafts,
    draftSingles: singles.drafts,
  };
}

/**
 * A page position as the next request hands it back: opaque to the client,
 * and parsed by `schema` here rather than trusted, so a position a View never
 * wrote is refused as the caller's mistake.
 */
export function encodePosition(position: unknown): string {
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

/** {@link encodePosition}'s position, read back through `schema`. */
export function decodePosition<T>(value: string, schema: z.ZodType<T>): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    parsed = undefined;
  }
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
