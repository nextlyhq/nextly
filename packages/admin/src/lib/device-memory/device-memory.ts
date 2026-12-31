/**
 * What the admin keeps on this device between visits, and the one module that
 * reads, writes and forgets it.
 *
 * A fresh tab otherwise starts from nothing, so it can draw no menu until the
 * server answers. The admin keeps a small map of the site on the device so the
 * next fresh tab can draw its rail and Content panel at once, then replaces
 * them with what the server sends. It keeps an ALLOWED LIST, never a cache of
 * responses:
 *
 * - **`menu`**: the navigation as this person saw it (the rail's entries and
 *   the Content panel's collections and Singles, names and links only);
 * - **`schema`**: the schema of a collection, Single or field group the server
 *   answered this person, with the tag (`ETag`) it was answered with, so a
 *   later read can ask "has it changed?" instead of being sent it again;
 * - **`branding`**: the site's public branding (logo, name, favicon), which
 *   the sign-in page already shows to anyone;
 * - **`layout`**: how the admin's own parts were last drawn for this person,
 *   as numbers alone (how many rows a list drew), so an outline drawn before
 *   the server answers stands as tall as the part that replaces it;
 * - interface preferences (a folded panel, pinned items), under their own keys;
 * - the record that someone signed in here, which picks the first screen;
 * - the record of whom the server last confirmed here, their user id, so a
 *   preference kept under a person's own id is read for that person alone,
 *   and a page knows when the server confirms someone else.
 *
 * Never an entry, a media item, a user record, a form's values, a session
 * token or a permission list: {@link remember} refuses every kind not listed,
 * and a schema whose address is not a schema read.
 *
 * **Labels.** The menu and the schemas describe what one person may see at one
 * moment, so each is kept with the labels it was true under: the person, this
 * admin build, the schema version and the permission version. Before the
 * server answers only the build can be checked; once it answers
 * ({@link confirmLabels}) anything kept under other labels is discarded, and
 * from then on only an exact match is read. What is learnt before that answer
 * is held in memory and written under the labels the answer gives.
 *
 * **Forgetting.** Signing out, or the server saying the session ended, removes
 * everything about the person in every tab ({@link forgetPerson}, announced
 * to the other tabs with {@link announceSignedOut}). The public branding stays,
 * so the sign-in screen keeps the site's own look. A session can also end
 * with nothing here told (the server could not be reached as it ended, or a
 * host app replaced the cookie): the server then confirming someone other
 * than the person it last confirmed here begins a new session, so nothing
 * asked or waiting for the last person is kept or sent for the next. What is
 * labelled with the last person is discarded with the labels, and what is
 * kept under a person's own id stays theirs, read only once they are
 * confirmed here again.
 *
 * **The off switch.** A site can turn remembering off. The server says so with
 * every startup answer ({@link applyRememberingSwitch}); the admin then removes
 * everything it kept, the branding too, and writes nothing more on this page.
 *
 * Storage can be unavailable (a private window, blocked site data, a full
 * quota), so every access is guarded: what cannot be read is not remembered,
 * and what cannot be written is simply not kept.
 *
 * @module lib/device-memory/device-memory
 */
import * as z from "zod/mini";

import { adminVersion } from "@admin/lib/admin-version";

/** Where the record that someone signed in here is kept. */
export const SIGNED_IN_HERE_KEY = "nextly:admin:signed-in-here";

/**
 * Where the user id of the person the server last confirmed in this browser
 * is kept, so a later page knows whether the person it confirms is someone
 * else. Like the record above, never an interface preference.
 */
const CONFIRMED_PERSON_KEY = "nextly:admin:confirmed-person";

/**
 * Where the user id is kept of the person whose choices the ones kept here
 * with no name on them are, once someone else was confirmed with no sign-out
 * before ({@link followPerson}). Like the records above, never an interface
 * preference.
 */
const UNNAMED_CHOICES_KEY = "nextly:admin:unnamed-choices-of";

/** The prefix every remembered entry is kept under. */
export const DEVICE_MEMORY_PREFIX = "nextly:admin:memory:";

/** Where the site's public branding is kept: the one entry a sign-out keeps. */
export const REMEMBERED_BRANDING_KEY = `${DEVICE_MEMORY_PREFIX}branding`;

/** The channel a tab tells the others on that the person signed out. */
const SIGN_OUT_CHANNEL = "nextly:admin:device-memory";

/**
 * The admin's own keys in this browser's storage: everything it writes is
 * under one of these. Read by the forgetting, so a key written by an older
 * admin version, by a hook that keeps an interface preference, or by an
 * editor a plugin mounts in the admin, is forgotten with the rest, whether or
 * not anything on this page registered it. Every spelling of the name is
 * read, `nextly:`, `nextly-` and `nextly.`, as each is in use.
 */
const ADMIN_KEY_PREFIXES = ["nextly:", "nextly-", "nextly."] as const;
const ADMIN_KEYS = new Set(["builder.showSystemInternals"]);

/**
 * Keys outside the admin's own spelling that hold an interface preference
 * all the same, registered by whatever keeps one there (the theme, under the
 * key its host chose), so forgetting the person and the off switch reach
 * them too.
 */
const registeredKeys = new Set<string>();

/** Treat `key` as one of the admin's own interface preferences. */
export function registerPreferenceKey(key: string): void {
  registeredKeys.add(key);
}

/** Whether `key` is one of the admin's own storage keys. */
function isAdminStorageKey(key: string): boolean {
  return (
    ADMIN_KEYS.has(key) ||
    registeredKeys.has(key) ||
    ADMIN_KEY_PREFIXES.some(prefix => key.startsWith(prefix))
  );
}

/** What a remembered entry is kept under, besides its data. */
interface MemoryLabels {
  /** The person the entry describes the site for: their user id. */
  user: string;
  /** The admin build that wrote it, whose shapes it is in. */
  build: string;
  /** The stored schema version the server served when it was written. */
  schemaVersion: string;
  /** The permission version the server served when it was written. */
  permissionVersion: string;
}

/** The labels the server's answer gives; the build is this page's own. */
export type ServerLabels = Omit<MemoryLabels, "build">;

/** This admin build's label: its release, or `source` for a source build. */
export function buildLabel(): string {
  return adminVersion() ?? "source";
}

// ---------------------------------------------------------------------------
// The kinds the store keeps
// ---------------------------------------------------------------------------

/** A short text kept in an entry: a name, a slug, an icon's name. */
const name = z.string().check(z.minLength(1), z.maxLength(200));
/** A link within the admin: an absolute path on this origin, or none. */
const adminLink = z.string().check(
  z.maxLength(500),
  z.refine(
    href => href === "#" || (href.startsWith("/") && !href.startsWith("//"))
  )
);

const railEntrySchema = z.object({
  id: name,
  label: name,
  href: adminLink,
  /** The icon's name, for an entry the admin does not draw an icon for itself. */
  icon: z.optional(name),
});

const contentItemSchema = z.object({
  slug: name,
  label: name,
  icon: z.optional(name),
  /** The `sidebarGroup` a collection is listed under, and its shown name. */
  group: z.optional(z.object({ slug: name, label: name })),
});

/**
 * The navigation as one person saw it: names and links, nothing a screen
 * reads as data. Parsed on the way in and out, so nothing beyond these fields
 * is ever kept.
 */
const rememberedMenuSchema = z.object({
  rail: z.array(railEntrySchema).check(z.maxLength(64)),
  /** Which headings the Content panel shows, so they are drawn from memory. */
  parts: z.object({ collections: z.boolean(), singles: z.boolean() }),
  collections: z.array(contentItemSchema).check(z.maxLength(1000)),
  singles: z.array(contentItemSchema).check(z.maxLength(1000)),
});

export type RememberedMenu = z.infer<typeof rememberedMenuSchema>;
export type RememberedRailEntry = z.infer<typeof railEntrySchema>;
export type RememberedContentItem = z.infer<typeof contentItemSchema>;

/** A schema as the server answered it, with the tag it carried. */
const rememberedSchemaSchema = z.object({
  etag: z.string().check(z.minLength(1), z.maxLength(200)),
  body: z.record(z.string(), z.unknown()),
});

export type RememberedSchema = z.infer<typeof rememberedSchemaSchema>;

const setText = z.catch(
  z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(2048))),
  undefined
);

/** The site's public branding: what the sign-in page shows anyone. */
const rememberedBrandingSchema = z.object({
  logoUrl: setText,
  logoUrlLight: setText,
  logoUrlDark: setText,
  logoText: setText,
  favicon: setText,
});

export type RememberedBranding = z.infer<typeof rememberedBrandingSchema>;

/** The name of one part of the admin whose drawn size is kept. */
const layoutPart = z.string().check(z.minLength(1), z.maxLength(200));

/**
 * The most parts the `layout` entry keeps. A write past it lets the parts
 * written longest ago go first (`rememberLayout`), so it never fails.
 */
const MAX_LAYOUT_PARTS = 500;

/**
 * How the admin's parts were last drawn: a whole number per part, and
 * nothing else. A part is named by where it is drawn (`list-rows:posts`),
 * never by what it shows, and holds a size, never a value read from it.
 */
const rememberedLayoutSchema = z
  .record(layoutPart, z.int().check(z.gte(0), z.lte(100_000)))
  .check(z.refine(parts => Object.keys(parts).length <= MAX_LAYOUT_PARTS));

type RememberedLayout = z.infer<typeof rememberedLayoutSchema>;

/**
 * The schema reads whose answers may be kept: one collection's, one Single's
 * or one field group's schema, by the address the admin reads it at. Never a
 * list, an entry or anything under one.
 */
const SCHEMA_READS: readonly RegExp[] = [
  /^\/collections\/schema\/[^/?#]+$/,
  /^\/collections\/(?!schema$)[^/?#]+$/,
  /^\/singles\/[^/?#]+\/schema$/,
  /^\/field-groups\/(?!schema$)[^/?#]+$/,
];

/** Whether a GET of `path` reads a schema the store may keep. */
export function isRememberedSchemaPath(path: string): boolean {
  return SCHEMA_READS.some(pattern => pattern.test(path));
}

/**
 * How each kind is checked on the way in, and which labels it carries: all of
 * them (`true`), so it is read again only for this person under the same
 * schema and access; the person alone (`"person"`); or none (`false`).
 */
const KINDS = {
  menu: { schema: rememberedMenuSchema, labelled: true },
  schema: { schema: rememberedSchemaSchema, labelled: true },
  branding: { schema: rememberedBrandingSchema, labelled: false },
  // This person's alone: how tall a part was drawn is a size, not something
  // they may read, and it stays as good a guess when the schema or anyone's
  // access changes, which moves the versions for every person at once (a
  // role, a grant or an account added anywhere in the install).
  layout: { schema: rememberedLayoutSchema, labelled: "person" },
} as const;

type MemoryKind = keyof typeof KINDS;

function isMemoryKind(kind: string): kind is MemoryKind {
  return Object.hasOwn(KINDS, kind);
}

/** The storage key of one entry. */
function entryKey(kind: MemoryKind, id: string): string {
  return id === ""
    ? `${DEVICE_MEMORY_PREFIX}${kind}`
    : `${DEVICE_MEMORY_PREFIX}${kind}:${id}`;
}

/** An entry as it is stored. */
const storedEntrySchema = z.object({
  labels: z.object({
    build: z.string(),
    user: z.optional(z.string()),
    schemaVersion: z.optional(z.string()),
    permissionVersion: z.optional(z.string()),
  }),
  data: z.unknown(),
});

type StoredEntry = z.infer<typeof storedEntrySchema>;

// ---------------------------------------------------------------------------
// This page's state
// ---------------------------------------------------------------------------

/** What this page knows of the server's answer and of the switch. */
interface PageState {
  /** Whether the site lets the admin remember: unknown until the server says. */
  remembering: "unknown" | "on" | "off";
  /** The labels the server's answer gave, once it has. */
  labels: ServerLabels | null;
  /** Labelled entries learnt before the server answered, by storage key. */
  pending: Map<string, { kind: MemoryKind; id: string; data: unknown }>;
  /**
   * Set once the person is forgotten on this page: what is still drawn for
   * them must not write them back, so labelled entries are refused until a
   * new session's answer gives new labels.
   */
  forgotten: boolean;
  /** How many sessions this tab has seen end ({@link forgetPerson}). */
  sessionsEnded: number;
  /**
   * Whether this tab has seen the server confirm a session since it last
   * forgot the person. Kept in memory, not storage, so a tab knows it was
   * signed in where the site keeps nothing on the device or storage refuses
   * it, and can still tell the other tabs when that session ends.
   */
  confirmedHere: boolean;
  /**
   * The user id the server last confirmed on this page, until the person is
   * forgotten. Kept in memory as well as in storage, so a page whose storage
   * refuses the record, or where the site turned remembering off, still
   * knows when someone else is confirmed.
   */
  person: string | null;
  /**
   * Preferences held in memory alone: where the site turned remembering off,
   * or storage refused them. They last as long as the page, as this tab's own
   * choices, until the person is forgotten.
   */
  tabMemory: Map<string, string>;
  /**
   * Preferences kept for the person ({@link keepPersonalPreference}) before
   * this page confirmed anyone, by name: kept under the person's id once the
   * server confirms them, unless it confirms someone else.
   */
  personalPending: Map<string, string>;
  /**
   * Which of the person's sessions this page is in, counted up each time the
   * person is forgotten. An answer, or a schema read, that was asked for in
   * an earlier one is about someone who has left, and labels or keeps
   * nothing.
   */
  session: number;
  /** Counted up whenever the labels or the person change, for subscribers. */
  revision: number;
}

const state: PageState = {
  remembering: "unknown",
  labels: null,
  pending: new Map(),
  forgotten: false,
  confirmedHere: false,
  sessionsEnded: 0,
  person: null,
  tabMemory: new Map(),
  personalPending: new Map(),
  session: 0,
  revision: 0,
};

/** Whoever draws from the device memory and must hear that it changed. */
const changeListeners = new Set<() => void>();

/**
 * Tell every subscriber the device memory changed: its labels moved, so what
 * was kept under the old ones is gone and should be kept again, or the person
 * was forgotten, so what is drawn from their preferences returns to the
 * defaults. Storage's own event reaches only the other tabs.
 */
function announceChange(): void {
  state.revision += 1;
  for (const listener of [...changeListeners]) listener();
}

/**
 * Call `listener` whenever the device memory changes in this tab: its labels
 * move, or the person is forgotten. Returns the unsubscribe. With
 * {@link deviceMemoryRevision}, the pair `useSyncExternalStore` takes.
 */
export function onDeviceMemoryChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** A number that changes whenever {@link onDeviceMemoryChange} is called. */
export function deviceMemoryRevision(): number {
  return state.revision;
}

/**
 * Which of the person's sessions this page is in. Read when asking the
 * server something whose answer is labelled or kept, and handed back with
 * the answer, so an answer that arrives after the person was forgotten is
 * known to be about someone who has left.
 */
export function deviceMemorySession(): number {
  return state.session;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readEntry(key: string): StoredEntry | undefined {
  let text: string | null = null;
  try {
    text = storage()?.getItem(key) ?? null;
  } catch {
    return undefined;
  }
  if (text === null) return undefined;
  try {
    const parsed = storedEntrySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function writeRaw(key: string, value: string): boolean {
  try {
    const store = storage();
    if (store === null) return false;
    store.setItem(key, value);
    return true;
  } catch {
    // Refused (a private window, a full quota): the entry is simply not kept.
    return false;
  }
}

function removeRaw(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // Refused: nothing could have been kept there either.
  }
}

/** The keys of `store` that `keep` holds, read before any is removed. */
function keysOf(
  store: Storage | null,
  keep: (key: string) => boolean
): string[] {
  if (store === null) return [];
  const keys: string[] = [];
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && keep(key)) keys.push(key);
    }
  } catch {
    return keys;
  }
  return keys;
}

/** Whether an entry's labels say it is still true now. */
function labelsMatch(kind: MemoryKind, labels: StoredEntry["labels"]): boolean {
  if (labels.build !== buildLabel()) return false;
  const scope: boolean | "person" = KINDS[kind].labelled;
  if (scope === false) return true;
  // Before the server answers only the build can be compared.
  const now = state.labels;
  if (now === null) return true;
  if (labels.user !== now.user) return false;
  return (
    scope === "person" ||
    (labels.schemaVersion === now.schemaVersion &&
      labels.permissionVersion === now.permissionVersion)
  );
}

// ---------------------------------------------------------------------------
// Remembering and recalling
// ---------------------------------------------------------------------------

/**
 * Keep `data` as an entry of `kind` (one of the allowed list), under `id`
 * (the schema's address for a schema, empty otherwise). Returns whether it
 * was accepted: refused for any other kind, a schema address that is not a
 * schema read, data not of the kind's shape, or remembering turned off.
 *
 * A labelled entry learnt before the server's answer is held in memory and
 * written once the answer gives its labels. One learnt in an earlier
 * `session` (see {@link deviceMemorySession}) is about a person since
 * forgotten and is refused; by default it is learnt in this one.
 */
export function remember(
  kind: string,
  id: string,
  data: unknown,
  session: number = state.session
): boolean {
  if (!isMemoryKind(kind)) return false;
  if (kind === "schema" ? !isRememberedSchemaPath(id) : id !== "") return false;
  if (state.remembering === "off") return false;
  if (KINDS[kind].labelled && (state.forgotten || session !== state.session)) {
    return false;
  }
  const parsed = KINDS[kind].schema.safeParse(data);
  if (!parsed.success) return false;
  const key = entryKey(kind, id);
  if (KINDS[kind].labelled && state.labels === null) {
    state.pending.set(key, { kind, id, data: parsed.data });
    return true;
  }
  return writeEntry(kind, key, parsed.data);
}

function writeEntry(kind: MemoryKind, key: string, data: unknown): boolean {
  const labels: StoredEntry["labels"] =
    KINDS[kind].labelled && state.labels !== null
      ? { build: buildLabel(), ...state.labels }
      : { build: buildLabel() };
  return writeRaw(key, JSON.stringify({ labels, data } satisfies StoredEntry));
}

/**
 * The entry of `kind` under `id`, while its labels still hold; one that no
 * longer holds is removed rather than returned.
 */
function recall(kind: MemoryKind, id: string): unknown {
  const key = entryKey(kind, id);
  const pending = state.pending.get(key);
  if (pending !== undefined) return pending.data;
  const entry = readEntry(key);
  if (entry === undefined) return undefined;
  const parsed = KINDS[kind].schema.safeParse(entry.data);
  if (!parsed.success || !labelsMatch(kind, entry.labels)) {
    removeRaw(key);
    return undefined;
  }
  return parsed.data;
}

/** The remembered navigation, or undefined. */
export function recallMenu(): RememberedMenu | undefined {
  return recall("menu", "") as RememberedMenu | undefined;
}

/** Keep the navigation as this person sees it now. */
export function rememberMenu(menu: RememberedMenu): boolean {
  return remember("menu", "", menu);
}

/** The remembered answer to the schema read at `path`, or undefined. */
export function recallSchema(path: string): RememberedSchema | undefined {
  if (!isRememberedSchemaPath(path)) return undefined;
  return recall("schema", path) as RememberedSchema | undefined;
}

/**
 * Keep the answer to the schema read at `path`, with the tag it carried. A
 * read sent in an earlier `session` is not kept: its answer is about a
 * person since forgotten.
 */
export function rememberSchema(
  path: string,
  etag: string,
  body: unknown,
  session: number = state.session
): boolean {
  return remember("schema", path, { etag, body }, session);
}

/** How `part` was last drawn, or undefined where it is not remembered. */
export function recallLayout(part: string): number | undefined {
  const kept = recall("layout", "") as RememberedLayout | undefined;
  return kept !== undefined && Object.hasOwn(kept, part)
    ? kept[part]
    : undefined;
}

/**
 * Keep how `part` was drawn now, beside every other part kept. Refused, as
 * every kind is, where the site turned remembering off; and for a size that
 * is not a whole number from 0, which is no size.
 */
export function rememberLayout(part: string, size: number): boolean {
  if (!layoutPart.safeParse(part).success) return false;
  const kept = (recall("layout", "") as RememberedLayout | undefined) ?? {};
  if (kept[part] === size) return true;
  // Kept in the order written, the newest last, so past the cap the parts
  // written longest ago give way rather than the new one being refused.
  const others = Object.entries(kept).filter(([name]) => name !== part);
  const next: RememberedLayout = Object.fromEntries(
    others.slice(Math.max(0, others.length - (MAX_LAYOUT_PARTS - 1)))
  );
  next[part] = size;
  return remember("layout", "", next);
}

/** Every part kept under a name starting with `prefix`, in the order written. */
export function recallLayoutParts(prefix: string): Record<string, number> {
  const kept = (recall("layout", "") as RememberedLayout | undefined) ?? {};
  const parts: Record<string, number> = {};
  for (const [name, size] of Object.entries(kept)) {
    if (name.startsWith(prefix)) parts[name] = size;
  }
  return parts;
}

/** Forget the parts `forgotten` says, keeping every other. */
export function forgetLayoutParts(forgotten: (part: string) => boolean): void {
  const kept = recall("layout", "") as RememberedLayout | undefined;
  if (kept === undefined) return;
  const next: RememberedLayout = {};
  for (const [name, size] of Object.entries(kept)) {
    if (!forgotten(name)) next[name] = size;
  }
  if (Object.keys(next).length !== Object.keys(kept).length) {
    remember("layout", "", next);
  }
}

/** The remembered public branding; empty when none is kept. */
export function recallBranding(): RememberedBranding {
  const kept = recall("branding", "") as RememberedBranding | undefined;
  if (kept === undefined) return {};
  // Only the keys set, so a merge over other branding adds nothing empty.
  return Object.fromEntries(
    Object.entries(kept).filter(([, value]) => value !== undefined)
  );
}

/** Keep the site's public branding, from any object carrying it. */
export function rememberBranding(branding: Record<string, unknown>): boolean {
  const parsed = rememberedBrandingSchema.safeParse(branding);
  return parsed.success && remember("branding", "", parsed.data);
}

// ---------------------------------------------------------------------------
// The record that someone signed in here
// ---------------------------------------------------------------------------

/** Whether this browser has a record of a sign-in to this admin. */
export function hasSignedInHere(): boolean {
  try {
    return storage()?.getItem(SIGNED_IN_HERE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Record that the server confirmed a session in this browser, unless the site
 * turned remembering off. It grants nothing: it only picks the first screen,
 * the frame for a browser that signed in here and the sign-in form otherwise.
 */
export function rememberSignedInHere(): void {
  // Known to this tab whatever storage does: it is what says the other tabs
  // must hear when this session ends.
  state.confirmedHere = true;
  if (state.remembering === "off") return;
  writeRaw(SIGNED_IN_HERE_KEY, "1");
}

// ---------------------------------------------------------------------------
// Interface preferences
// ---------------------------------------------------------------------------

/**
 * Whether `key` may hold an interface preference: an admin key, not an
 * entry's or one of the admin's own records.
 */
function isPreferenceKey(key: string): boolean {
  return (
    isAdminStorageKey(key) &&
    key !== SIGNED_IN_HERE_KEY &&
    key !== CONFIRMED_PERSON_KEY &&
    key !== UNNAMED_CHOICES_KEY &&
    !key.startsWith(DEVICE_MEMORY_PREFIX)
  );
}

/** The interface preference kept under `key`, or null. */
export function recallPreference(key: string): string | null {
  if (!isPreferenceKey(key)) return null;
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * Keep an interface preference under `key`, one of the admin's own keys.
 * Returns whether it was kept: not when remembering is off, or storage
 * refused it.
 */
export function rememberPreference(key: string, value: string): boolean {
  if (!isPreferenceKey(key) || state.remembering === "off") return false;
  return writeRaw(key, value);
}

/**
 * Forget the interface preference kept under `key`, one of the admin's own
 * keys: for a preference moved off the device, so it is never read again.
 */
export function forgetPreference(key: string): void {
  if (!isPreferenceKey(key)) return;
  removeRaw(key);
}

/**
 * The preference this tab keeps under `key`, one of the admin's own keys:
 * what this page holds in memory, else the tab's session storage, read only
 * while the site lets the admin remember.
 */
export function recallTabPreference(key: string): string | null {
  if (!isPreferenceKey(key)) return null;
  const held = state.tabMemory.get(key);
  if (held !== undefined) return held;
  if (state.remembering === "off") return null;
  try {
    return sessionStore()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * Keep a preference for this tab alone under `key`: in the tab's session
 * storage, or, where the site turned remembering off or the storage refuses
 * it, in this page's memory, so it still holds while the page does.
 */
export function rememberTabPreference(key: string, value: string): void {
  if (!isPreferenceKey(key)) return;
  if (state.remembering === "off") {
    state.tabMemory.set(key, value);
    return;
  }
  let kept = false;
  try {
    const store = sessionStore();
    store?.setItem(key, value);
    kept = store !== null;
  } catch {
    // Refused (a private window, a full quota): held in memory below.
  }
  if (!kept) state.tabMemory.set(key, value);
}

/** Remove the preference this tab keeps under `key`, wherever it is kept. */
export function forgetTabPreference(key: string): void {
  if (!isPreferenceKey(key)) return;
  state.tabMemory.delete(key);
  try {
    sessionStore()?.removeItem(key);
  } catch {
    // Refused: nothing could have been kept there either.
  }
}

/**
 * The preference under `key`, one of the admin's own keys or a registered
 * one: what this page holds in memory (where the device keeps nothing), else
 * what this browser's storage keeps.
 */
export function recallHeldPreference(key: string): string | null {
  if (!isPreferenceKey(key)) return null;
  return state.tabMemory.get(key) ?? recallPreference(key);
}

/**
 * Keep the preference under `key` in this browser's storage, or, where the
 * site turned remembering off or storage refuses it, in this page's memory,
 * so it holds while the page does, until the person is forgotten.
 */
export function keepHeldPreference(key: string, value: string): void {
  if (!isPreferenceKey(key)) return;
  if (rememberPreference(key, value)) state.tabMemory.delete(key);
  else state.tabMemory.set(key, value);
}

/** Where a preference named `name` is kept for `person`: under their id. */
function personalKey(name: string, person: string): string {
  return `${name}:${person}`;
}

/**
 * The preference named `name` kept for the person last confirmed here (by
 * this page, else by the device's record), under their own id, so two people
 * taking turns in one browser each find their own; null where none is.
 */
export function recallPersonalPreference(name: string): string | null {
  const person = state.person ?? recordedPerson();
  return person === null
    ? null
    : recallHeldPreference(personalKey(name, person));
}

/**
 * Keep a preference named `name`, one of the admin's own, for the person this
 * page confirmed, under their own id. Before the page confirms anyone it is
 * held, and kept once the server confirms someone, unless that is someone
 * other than the person last confirmed here: it was learnt before the switch,
 * so it is not kept for either. Nor is it kept once another tab confirmed
 * someone else: the server may have answered for them.
 */
export function keepPersonalPreference(name: string, value: string): void {
  const person = state.person;
  if (person === null) {
    state.personalPending.set(name, value);
    return;
  }
  const recorded = recordedPerson();
  if (recorded !== null && recorded !== person) return;
  keepHeldPreference(personalKey(name, person), value);
}

/** Remove the preference under `key`, from storage and this page's memory. */
export function forgetHeldPreference(key: string): void {
  if (!isPreferenceKey(key)) return;
  state.tabMemory.delete(key);
  removeRaw(key);
}

// ---------------------------------------------------------------------------
// The server's answer
// ---------------------------------------------------------------------------

/**
 * The server's answer has given the labels: discard everything kept under
 * other ones, write what was learnt before it, and from now on read only what
 * matches them exactly. Where it confirms someone other than the person last
 * confirmed here, a new session begins first ({@link followPerson}).
 */
export function confirmLabels(labels: ServerLabels): void {
  const switched = followPerson(labels.user);
  if (state.remembering === "off") {
    // Nothing is kept or labelled, but a new session began, and whoever
    // draws from this page's memory is told.
    if (switched) announceChange();
    return;
  }
  state.forgotten = false;
  state.labels = { ...labels };
  sweep();
  const pending = [...state.pending.entries()];
  state.pending.clear();
  for (const [key, entry] of pending) writeEntry(entry.kind, key, entry.data);
  // Once, after the new labels are in place: told of a switch any earlier,
  // whoever keeps the menu would keep it while nothing labelled may be.
  announceChange();
}

/** The user id kept under `key`, one of the records above, or null. */
function personUnder(key: string): string | null {
  try {
    const kept = storage()?.getItem(key) ?? null;
    return kept === "" ? null : kept;
  } catch {
    return null;
  }
}

/** The user id the device's record names, or null where none is read. */
function recordedPerson(): string | null {
  return personUnder(CONFIRMED_PERSON_KEY);
}

/**
 * The person the server confirmed on this page, or null until it has: the one
 * the page's requests are made as, which nothing kept on the device can say.
 */
export function confirmedPerson(): string | null {
  return state.person;
}

/**
 * Whether a choice kept here with no name on it may be `person`'s. It is not
 * once they were confirmed after someone else with no sign-out in between:
 * then it is the earlier person's, and waits for their return.
 */
export function mayHoldChoicesOf(person: string): boolean {
  const kept = personUnder(UNNAMED_CHOICES_KEY);
  return kept === null || kept === person;
}

/**
 * Note that the server confirmed `user`, beginning a new session when the
 * person last confirmed here was someone else. Returns whether it was.
 *
 * Signing out forgets the person and this record with them, so someone else
 * confirmed here means a session ended with nothing here told: the server
 * could not be reached as it ended and the next person signed in on the
 * sign-in page, or a host app replaced the cookie. An answer asked for the
 * last person keeps nothing and a change they left waiting is not sent (a new
 * session, as {@link forgetPerson} begins), and what this page learnt before
 * the answer is not written, as it may have been learnt for them. Nothing
 * else stored is removed: what is labelled with the last person is discarded
 * with the labels, and what is kept under a person's own id (their copy of
 * the server's preferences, the Page Builder's settings per author) stays
 * theirs. What is kept with no name on it was the earlier person's, so whose
 * it is is noted, the first time only ({@link mayHoldChoicesOf}).
 *
 * The person last confirmed is the one this page confirmed, or the one the
 * device's record names; either differing is a switch: another tab may have
 * confirmed the new person already, while this page's memory and session
 * storage still hold the last one's. A device with no record
 * (none confirmed since the last sign-out, or one kept by a build that wrote
 * no record) forgets nothing: whoever came before was forgotten when they
 * signed out, and what was kept since may be this person's own choice.
 */
function followPerson(user: string): boolean {
  const earlier = [state.person, recordedPerson()].find(
    person => person !== null && person !== user
  );
  const switched = earlier !== undefined && earlier !== null;
  if (switched) {
    if (
      state.remembering !== "off" &&
      personUnder(UNNAMED_CHOICES_KEY) === null
    ) {
      writeRaw(UNNAMED_CHOICES_KEY, earlier);
    }
    state.session += 1;
    state.pending.clear();
    state.personalPending.clear();
  }
  state.person = user;
  if (state.remembering !== "off") writeRaw(CONFIRMED_PERSON_KEY, user);
  const personal = [...state.personalPending.entries()];
  state.personalPending.clear();
  for (const [name, value] of personal) {
    keepHeldPreference(personalKey(name, user), value);
  }
  return switched;
}

/**
 * The server's answer gave no permission version (it could not vouch for
 * one): nothing can say whether the person's access changed since the menu
 * and the schemas were kept, so they are discarded, and nothing labelled is
 * kept on this page.
 */
export function discardLabelledMemory(): void {
  state.labels = null;
  state.pending.clear();
  state.forgotten = true;
  for (const key of keysOf(storage(), k =>
    k.startsWith(DEVICE_MEMORY_PREFIX)
  )) {
    const kind = key.slice(DEVICE_MEMORY_PREFIX.length).split(":")[0];
    if (!isMemoryKind(kind) || KINDS[kind].labelled) removeRaw(key);
  }
}

/**
 * The schema version moved while this page is open (another tab, or a
 * code-first change, saved the schema): what was kept under the old version
 * is discarded, and what is written next carries the new one.
 */
export function noteRememberedSchemaVersion(schemaVersion: string): void {
  if (state.labels === null || state.labels.schemaVersion === schemaVersion) {
    return;
  }
  state.labels = { ...state.labels, schemaVersion };
  sweep();
  // What was kept under the old version is gone, the menu included, though
  // the menu as drawn may not have changed at all: told, whoever keeps it
  // keeps it again under the new one.
  announceChange();
}

/** Remove every kept entry whose labels no longer hold. */
function sweep(): void {
  for (const key of keysOf(storage(), k =>
    k.startsWith(DEVICE_MEMORY_PREFIX)
  )) {
    const kind = key.slice(DEVICE_MEMORY_PREFIX.length).split(":")[0];
    const entry = readEntry(key);
    if (
      !isMemoryKind(kind) ||
      entry === undefined ||
      !labelsMatch(kind, entry.labels)
    ) {
      removeRaw(key);
    }
  }
}

/**
 * The site's switch, as the server's answer gives it: off removes everything
 * the admin kept on this device, the public branding too, and nothing more is
 * written on this page.
 */
export function applyRememberingSwitch(on: boolean): void {
  state.remembering = on ? "on" : "off";
  if (!on) forgetEverything();
}

// ---------------------------------------------------------------------------
// Forgetting
// ---------------------------------------------------------------------------

/**
 * Remove everything about the person: the menu, the schemas, the interface
 * preferences and the signed-in record, in this browser's storage and this
 * tab's session storage. The public branding stays. Labelled entries are not
 * written again until the next session's answer gives new labels.
 *
 * Returns whether there was anyone to forget: this browser kept a record of
 * a sign-in, or this tab saw the server confirm a session. The second holds
 * where nothing is kept on the device, so the caller tells the other tabs of
 * a session that ended either way.
 */
export function forgetPerson(): boolean {
  const knewSomeone = hasSignedInHere() || state.confirmedHere;
  state.sessionsEnded += 1;
  // Only forgetting the person ends what this tab knew of their session, and
  // its choices held in memory: the off switch removes what is stored, and
  // the session goes on. The record of whom the server confirmed goes too (it
  // is not the branding), so a choice made on the sign-in page afterwards is
  // not taken for theirs when the next person is confirmed.
  state.confirmedHere = false;
  state.person = null;
  state.tabMemory.clear();
  state.personalPending.clear();
  // A new session begins: an answer still on its way for the one that ended
  // labels nothing, a read sent in it keeps nothing, and a change waiting its
  // turn in it is not sent.
  state.session += 1;
  forget(key => key !== REMEMBERED_BRANDING_KEY);
  // What this tab still draws from the person's preferences (the theme
  // among them) returns to the defaults now, not on the next visit.
  announceChange();
  return knewSomeone;
}

/**
 * How many sessions this tab has seen end: each sign-out, or the server
 * saying the session ended ({@link forgetPerson}). What the page learnt in a
 * session before it ended is about that session, not a later one.
 */
export function sessionsEnded(): number {
  return state.sessionsEnded;
}

/** Remove everything the admin kept on this device. */
function forgetEverything(): void {
  forget(() => true);
}

function forget(include: (key: string) => boolean): void {
  state.labels = null;
  state.pending.clear();
  state.forgotten = true;
  const local = storage();
  for (const key of keysOf(local, k => isAdminStorageKey(k) && include(k))) {
    removeRaw(key);
  }
  const session = sessionStore();
  for (const key of keysOf(session, k => isAdminStorageKey(k) && include(k))) {
    try {
      session?.removeItem(key);
    } catch {
      // Refused: nothing could have been kept there either.
    }
  }
}

// ---------------------------------------------------------------------------
// Every open tab
// ---------------------------------------------------------------------------

function channel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(SIGN_OUT_CHANNEL);
  } catch {
    return null;
  }
}

/** Tell every other open tab of this admin that the person signed out. */
export function announceSignedOut(): void {
  const sender = channel();
  if (sender === null) return;
  try {
    sender.postMessage({ type: "signed-out" });
  } finally {
    sender.close();
  }
}

/**
 * Call `listener` when another tab says the person signed out, after this
 * tab's own memory of them is dropped so nothing it is still drawing writes it
 * back. Returns the unsubscribe.
 */
export function onSignedOutElsewhere(listener: () => void): () => void {
  const receiver = channel();
  if (receiver === null) return () => {};
  receiver.onmessage = (event: MessageEvent<unknown>) => {
    const type = (event.data as { type?: unknown } | null)?.type;
    if (type !== "signed-out") return;
    // Forgotten here as in the tab that signed out, this tab's own session
    // storage and memory included, which no other tab can reach. Not told
    // on: the tab that signed out already told every tab.
    forgetPerson();
    listener();
  };
  return () => receiver.close();
}

/**
 * Forget this page's knowledge of the server's answer. For tests, which load
 * the admin many times in one process.
 *
 * @internal
 */
export function resetDeviceMemoryForTests(): void {
  state.remembering = "unknown";
  state.labels = null;
  state.pending.clear();
  state.forgotten = false;
  state.sessionsEnded = 0;
  state.confirmedHere = false;
  state.person = null;
  state.tabMemory.clear();
  state.personalPending.clear();
  state.session = 0;
  state.revision = 0;
}
