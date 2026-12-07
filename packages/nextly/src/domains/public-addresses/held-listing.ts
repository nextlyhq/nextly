/**
 * What a participant reads to bring its record up to date at start: every
 * document's held addresses, a page at a time in id order, each with when it
 * was made, and a fingerprint of everything those addresses are made from.
 *
 * Read on the pool, outside any save: a participant catching up runs from its
 * plugin's start, never inside a write.
 *
 * @module domains/public-addresses/held-listing
 */
import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di";
import { whenServicesRegistered } from "../../di/service-access";
import { PAGINATION_DEFAULTS } from "../../types/pagination";
import { resolveLocalizedFieldNames } from "../i18n/classify-fields";
import { appLocalization } from "../i18n/configured-locales";
import { resolveLocaleChain } from "../i18n/resolve-locale";

import { addressLanguages, heldIn, readEveryLanguage } from "./held-addresses";
import type { HeldAddressUpdate } from "./participants";
import { participationCount } from "./participation";
import {
  declaredFor,
  rootFor,
  siteTypes,
  startedNextly,
  type PublicAddressType,
} from "./public-address";
import { hasSiteRoot } from "./site-root";

/**
 * @experimental One page of a listing: what it holds now, and when it was
 * made, so a caller walking several types can settle claims oldest first.
 */
export interface HeldDocument extends HeldAddressUpdate {
  createdAt?: string;
}

/** When `document` was made, as ISO text, where it says. */
function createdAtOf(document: Readonly<Record<string, unknown>>): {
  createdAt?: string;
} {
  const made = document.createdAt;
  if (made instanceof Date) return { createdAt: made.toISOString() };
  return typeof made === "string" ? { createdAt: made } : {};
}

/**
 * The largest page {@link heldPage} hands back: one under the query's own
 * ceiling, so the extra row it reads to see whether another page follows is
 * never clamped away.
 */
const MAX_PAGE = PAGINATION_DEFAULTS.maxLimit - 1;
const DEFAULT_PAGE = 100;

/** The position after a page, as an opaque cursor. */
function cursorAt(lastId: string): string {
  return Buffer.from(lastId).toString("base64url");
}

/**
 * The id a cursor names, the last document of the page before; none for the
 * start, and for a cursor it never made.
 */
function lastIdOf(cursor: string | undefined): string | undefined {
  if (cursor === undefined || cursor === "") return undefined;
  const id = Buffer.from(cursor, "base64url").toString();
  return id === "" ? undefined : id;
}

function labelOf(document: Readonly<Record<string, unknown>>) {
  const title = document.title;
  return typeof title === "string" && title !== "" ? { label: title } : {};
}

/**
 * What `document` holds now, read as a save reads it (`readEveryLanguage`),
 * on a short transaction of its own.
 */
async function heldNow(
  type: PublicAddressType,
  collection: string,
  id: string,
  document: Record<string, unknown>,
  roots?: ReadonlyMap<string, string | null>
) {
  return container.get<DrizzleAdapter>("adapter").transaction(async tx =>
    heldIn(
      type,
      await readEveryLanguage(tx, {
        collection,
        id,
        data: document,
        operation: "update",
      }),
      tx,
      roots
    )
  );
}

/**
 * The entry `type` serves at the home root, by language, read once for a
 * page of documents rather than once for each; empty where no plugin
 * chooses one for it.
 */
async function rootsOf(
  type: PublicAddressType
): Promise<Map<string, string | null>> {
  const roots = new Map<string, string | null>();
  if (type.kind !== "collection" || !hasSiteRoot(type.slug)) return roots;
  for (const language of addressLanguages()) {
    const declared = await declaredFor(type, language);
    roots.set(language, await rootFor(type, declared, language));
  }
  return roots;
}

/**
 * A Single's one update: its fixed address in each language it is published
 * in, read as a save reads it, on a transaction of its own.
 */
async function singleHeld(type: PublicAddressType): Promise<HeldDocument[]> {
  const nextly = await startedNextly();
  // Read only: a Single never saved has nothing to hold, and listing must
  // not create it.
  // Trusted: the listing reads every document's addresses, whoever may see it.
  const single = (await nextly.findSingle({
    slug: type.slug,
    createIfMissing: false,
    overrideAccess: true,
  } as never)) as Record<string, unknown> | null;
  if (single === null) return [];
  const id = String(single.id);
  const holds = await heldNow(type, `single:${type.slug}`, id, single);
  return [
    {
      holder: { collection: `single:${type.slug}`, id, ...labelOf(single) },
      ...createdAtOf(single),
      holds,
    },
  ];
}

/**
 * One page of `type`'s documents, in id order, each with every address it
 * holds now and when it was made, and the cursor of the next page where there
 * is one: a caller that settles claims oldest first sorts by `createdAt`. One read for the page, and one per language for the versions
 * published in it.
 */
export async function heldPage(args: {
  type: PublicAddressType;
  after?: string;
  limit?: number;
}): Promise<{ items: HeldDocument[]; next?: string }> {
  // Started during the boot, not awaited, this waits for the boot to finish.
  await whenServicesRegistered();
  const { type } = args;
  const after = lastIdOf(args.after);
  if (type.kind === "single") {
    return { items: after === undefined ? await singleHeld(type) : [] };
  }
  const limit = Math.min(Math.max(args.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  const nextly = await startedNextly();
  // By id, each page after the last id of the one before, so a document
  // deleted or made while a caller pages through can never move one it has
  // not read yet behind where it has been. One more than asked, to know
  // whether another page follows.
  // Trusted, as the Single's read above: every document, drafts included.
  const page = await nextly.find({
    collection: type.slug,
    sort: "id",
    ...(after === undefined ? {} : { where: { id: { greater_than: after } } }),
    limit: limit + 1,
    status: "all",
    overrideAccess: true,
  } as never);
  const documents = page.items.slice(0, limit);
  if (documents.length === 0) return { items: [] };

  // Each document read exactly as a save reads it, so a catch-up records
  // what the save path would, never what a read reaches through fallback.
  const roots = await rootsOf(type);
  const items: HeldDocument[] = [];
  for (const document of documents) {
    const id = String(document.id);
    items.push({
      holder: { collection: type.slug, id, ...labelOf(document) },
      ...createdAtOf(document),
      holds: await heldNow(type, type.slug, id, document, roots),
    });
  }
  const more = page.items.length > limit;
  const last = items.at(-1)?.holder.id;
  return more && last !== undefined
    ? { items, next: cursorAt(last) }
    : { items };
}

/**
 * A digest of what every held address is made from: each site type's address
 * template in each language, the languages, and how each resolves an
 * untranslated field. It changes when a declaration, a template a plugin
 * supplies, the language list or the fallback settings change, and not
 * otherwise.
 */
export async function addressFingerprint(): Promise<string> {
  await whenServicesRegistered();
  const languages = addressLanguages();
  const localization = appLocalization();
  // How each language resolves an untranslated field changes what it holds,
  // so its chain counts as much as the templates do: the fallback switch,
  // each language's own fallbacks and the default all show in the chains.
  const parts: string[] = [
    // Goes up after a start that ran with another set of participating
    // plugins, so a participant that was not running then catches up.
    `participation:${participationCount()}`,
    `languages:${languages.join(",")}`,
    `default:${localization?.defaultLocale ?? ""}`,
    ...languages.map(
      language =>
        `chain:${language}:${(resolveLocaleChain(localization, language, undefined) ?? [language]).join(",")}`
    ),
  ];
  for (const { type, row } of await siteTypes()) {
    // Which fields are kept per language decides what an address field reads
    // in each language, so a field becoming translated changes the digest.
    const translated = resolveLocalizedFieldNames(
      (row.fields ?? []) as Parameters<typeof resolveLocalizedFieldNames>[0],
      row.localized === true
    );
    // Whether it has Draft/Published decides which documents hold at all.
    parts.push(
      `${type.kind}:${type.slug}|translated:${[...translated].sort().join(",")}`,
      `${type.kind}:${type.slug}|status:${row.status === true}`
    );
    // An entry served at the home root holds the root in place of its own
    // address, so a plugin starting or ceasing to choose one changes what
    // the type's documents hold. Added only where one is chosen, so every
    // other type keeps the fingerprint it had.
    if (type.kind === "collection" && hasSiteRoot(type.slug)) {
      parts.push(`${type.kind}:${type.slug}|root`);
    }
    for (const language of languages) {
      const declared = await declaredFor(type, language, row);
      parts.push(
        // The field holding entries' own addresses changes every address
        // too, so it is part of the fingerprint; added only where named, so
        // a declaration without one keeps the fingerprint it had.
        `${type.kind}:${type.slug}|${language}|${declared?.template ?? ""}|${declared?.pathFields.join(",") ?? ""}${declared?.entryField === undefined ? "" : `|own:${declared.entryField}`}`
      );
    }
  }
  return createHash("sha256").update(parts.sort().join("\n")).digest("hex");
}
