/**
 * `/api/me/preferences`: what the admin remembers for the signed-in person
 * wherever they sign in, so a second device draws the admin as they left it.
 *
 *   GET   /api/me/preferences   every preference, each at its default when unset
 *   PATCH /api/me/preferences   change some of them; answers every preference
 *
 * The person is always the signed-in user, never a parameter, and an API key
 * is refused: these are a person's own, and a key has none. Each value is a
 * row of `nextly_dashboard_preferences`, so no schema holds them but the
 * {@link ME_PREFERENCES} registry here: a preference's name in the API, the
 * key it is stored under, the values it may take and its default. The read,
 * the write and the change body are all derived from that one list, so a new
 * preference is one entry in it.
 *
 * A stored value holds at most `DASHBOARD_PREFERENCE_VALUE_MAX` characters. The
 * Content panel's folds are kept as one value, so a person keeps about a dozen
 * folds that differ from their default: a fold past that lets go of the oldest,
 * whose heading returns to its default, and a change naming more than a value
 * can hold is refused, and nothing of it is kept.
 *
 * @module api/me-preferences
 * @experimental Until the admin's preferences are all built on it.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import { container } from "../di/container";
import {
  type DashboardPreferenceKey,
  DashboardPreferences,
} from "../domains/dashboard/dashboard-preferences";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { DASHBOARD_PREFERENCE_VALUE_MAX } from "../schemas/dashboard-preferences/table-name";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { readBoundedJsonBody } from "./read-json-body";
import { respondDoc, respondMutation } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";

/** A change names a few preferences; nothing larger is a real one. */
const MAX_BODY_BYTES = 4 * 1024;

/**
 * The most fold changes one request may name. The panel sends one per click;
 * a body naming more than a stored value could ever hold is not a real one.
 */
const MAX_FOLD_CHANGES = 32;

/** Whether `text` holds no C0 or C1 control character, newline included. */
function withoutControlCharacters(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

/**
 * A fold's key, as the admin names its panel's parts: `collections`,
 * `singles`, `group:<name>`, `plugin:<package>:open` and the like. A group's
 * name and a plugin's package bring spaces, `@`, `/` and any letter, so any
 * text is a key, but never a control character: a key is kept as JSON and
 * only ever looked up, never drawn.
 */
const foldKey = z.string().min(1).max(96).refine(withoutControlCharacters);

/**
 * The list a person last opened from the Content panel: a collection's list,
 * a Single or one of the panel's Views, by slug or name.
 */
const lastList = z
  .string()
  .regex(/^(collection|single|view):[A-Za-z0-9_-]{1,191}$/);

/** One preference that holds a single value from a fixed set or shape. */
interface ValuePreference<T> {
  kind: "value";
  key: DashboardPreferenceKey;
  schema: z.ZodType<T>;
  fallback: T;
}

/**
 * The Content panel's folds that differ from their default, kept as one list.
 * A change names each fold and whether it now differs, and is applied to the
 * stored list under the person's lock, so two devices folding different parts
 * at once both keep theirs.
 */
interface FoldsPreference {
  kind: "folds";
  key: DashboardPreferenceKey;
}

/**
 * Every preference, by the name the API gives it. Adding one is adding an
 * entry here and its key to `DashboardPreferenceKey`.
 */
const ME_PREFERENCES = {
  contentFolds: { kind: "folds", key: "content-folds" },
  contentLastList: {
    kind: "value",
    key: "content-last-list",
    schema: lastList.nullable(),
    fallback: null,
  },
  editorPanel: {
    kind: "value",
    key: "editor-panel",
    schema: z.enum(["open", "folded"]),
    fallback: "open",
  },
  // Media's grid or list. The grid is the default, so a person who chose the
  // grid and one who never chose read the same, and a stored value that is no
  // view reads as the grid without touching the other preferences.
  mediaView: {
    kind: "value",
    key: "media-view",
    schema: z.enum(["grid", "list"]),
    fallback: "grid",
  },
} satisfies Record<string, ValuePreference<unknown> | FoldsPreference>;

type Registry = typeof ME_PREFERENCES;
type Name = keyof Registry;

/** What each preference reads as: a value, or the folds as a list of keys. */
export type MePreferences = {
  [N in Name]: Registry[N] extends ValuePreference<infer T> ? T : string[];
};

const NAMES = Object.keys(ME_PREFERENCES) as Name[];

/** The folds a stored list holds, or none when nothing (or nothing valid) is. */
function storedFolds(stored: string | undefined): string[] {
  if (stored === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    // Only valid keys, once each, as written: a value something else wrote
    // reads as the folds it validly names.
    return [
      ...new Set(
        parsed.filter((each): each is string => foldKey.safeParse(each).success)
      ),
    ];
  } catch {
    return [];
  }
}

/**
 * The folds after `change`, oldest first: a fold that now differs from its
 * default is kept last (one named again moves there), one that no longer does
 * is let go, and every other stays as it was.
 *
 * Where they would no longer fit in a stored value, the oldest the change does
 * not name are let go until they do, so their headings return to their
 * default: a fold the person made long ago, or one of a group since renamed or
 * removed, which no heading is left to unfold, never stops a new one being
 * kept. A change naming more than fits on its own is left whole, for the store
 * to refuse.
 */
export function changedFolds(
  stored: readonly string[],
  change: Readonly<Record<string, boolean>>
): string[] {
  // Only the change's own names: `in` would also find what every object
  // inherits, so a stored `constructor` or `toString` fold would read as
  // named by every change and be let go.
  const kept = stored.filter(each => !Object.hasOwn(change, each));
  const named: string[] = [];
  for (const [each, differs] of Object.entries(change)) {
    if (differs) named.push(each);
  }
  while (
    kept.length > 0 &&
    JSON.stringify([...kept, ...named]).length > DASHBOARD_PREFERENCE_VALUE_MAX
  ) {
    kept.shift();
  }
  return [...kept, ...named];
}

/** Each preference from what is stored, its default where unset or unreadable. */
export function readPreferences(
  stored: ReadonlyMap<DashboardPreferenceKey, string>
): MePreferences {
  const read: Record<string, unknown> = {};
  for (const name of NAMES) {
    const preference: ValuePreference<unknown> | FoldsPreference =
      ME_PREFERENCES[name];
    const value = stored.get(preference.key);
    if (preference.kind === "folds") {
      read[name] = storedFolds(value);
      continue;
    }
    // A value is stored as JSON, so null and strings read back alike.
    let parsed: unknown = undefined;
    try {
      parsed = value === undefined ? undefined : JSON.parse(value);
    } catch {
      parsed = undefined;
    }
    const valid = preference.schema.safeParse(parsed);
    read[name] =
      value !== undefined && valid.success ? valid.data : preference.fallback;
  }
  return read as MePreferences;
}

/**
 * The fold changes a body names, as `{ <foldKey>: differs }`. A record built
 * from the body leaves out a `__proto__` key without a word, as it must, so it
 * cannot replace the record's prototype; the body is refused instead when it
 * names one, so a fold it named is never answered as kept while nothing of it
 * was. JSON parses `__proto__` as an own key, which is what is looked for.
 */
const foldChanges = z
  .unknown()
  .refine(
    each =>
      typeof each !== "object" ||
      each === null ||
      !Object.hasOwn(each, "__proto__")
  )
  .pipe(
    z
      .record(foldKey, z.boolean())
      .refine(each => Object.keys(each).length <= MAX_FOLD_CHANGES)
  );

/**
 * A change: some preferences, each a value it may take, and the folds as
 * `{ <foldKey>: differs }`. Strict, so a misspelt name is refused rather than
 * quietly ignored, and at least one preference must be named.
 */
const changeBody = z
  .object({
    contentFolds: foldChanges.optional(),
    contentLastList: ME_PREFERENCES.contentLastList.schema.optional(),
    editorPanel: ME_PREFERENCES.editorPanel.schema.optional(),
    mediaView: ME_PREFERENCES.mediaView.schema.optional(),
  })
  .strict()
  .refine(each => Object.keys(each).length > 0);

export type MePreferencesChange = z.infer<typeof changeBody>;

/** `body` as a change, or a refusal saying what a change may name. */
export function parsePreferencesChange(body: unknown): MePreferencesChange {
  const parsed = changeBody.safeParse(body);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message: `The body must name at least one of ${NAMES.join(", ")}, each with a value it may take.`,
    });
  }
  return parsed.data;
}

/**
 * The preferences repository a request reads and writes through. It writes
 * only through `update`, never the repository's plain `set`: see
 * {@link changeMePreferences}.
 */
export interface MePreferencesStore {
  getMany: DashboardPreferences["getMany"];
  update: DashboardPreferences["update"];
}

/** `userId`'s preferences, read in one query. */
export async function readMePreferences(
  store: MePreferencesStore,
  userId: string
): Promise<MePreferences> {
  const keys = NAMES.map(name => ME_PREFERENCES[name].key);
  return readPreferences(await store.getMany(userId, keys));
}

/**
 * Apply `change` for `userId`. The folds go first, inside their own lock: a
 * fold change that would hold more than a value may is refused before any
 * other preference of the change is written, so a refused change keeps
 * nothing.
 *
 * Every write, a value's too, goes through `update`, which locks the person's
 * `users` row before it touches their preference row. A plain upsert would
 * take those locks the other way round on MySQL: InnoDB locks the preference
 * row's index entry first, then takes a shared lock on the `users` row that
 * `user_id` references, so a value written beside a concurrent fold change,
 * holding the `users` row and waiting on the preference row, could deadlock
 * with it. One order for every write leaves no such cycle.
 */
export async function changeMePreferences(
  store: MePreferencesStore,
  userId: string,
  change: MePreferencesChange
): Promise<void> {
  const folds = change.contentFolds;
  if (folds !== undefined) {
    await store.update(userId, ME_PREFERENCES.contentFolds.key, stored =>
      JSON.stringify(changedFolds(storedFolds(stored), folds))
    );
  }
  for (const name of ["contentLastList", "editorPanel", "mediaView"] as const) {
    const value = change[name];
    if (value === undefined) continue;
    // A value replaces whatever was stored, so the change ignores it.
    await store.update(userId, ME_PREFERENCES[name].key, () =>
      JSON.stringify(value)
    );
  }
}

/**
 * The repository over the running instance's database. The route is answered
 * before the REST dispatcher, which would otherwise have booted the instance,
 * so it boots it here, once the person is known.
 */
async function store(): Promise<MePreferencesStore> {
  await getCachedNextly();
  return new DashboardPreferences(container.get<DrizzleAdapter>("adapter"));
}

export const getMyPreferences = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have preferences");
  return respondDoc(await readMePreferences(await store(), auth.userId), {
    headers: PRIVATE_NO_STORE_HEADERS,
  });
});

export const patchMyPreferences = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have preferences");
  // A precondition, before the body is read or anything moves: a change the
  // session cookie authenticated must come from the site's own pages.
  const crossSite = crossSiteSessionWrite(
    req,
    req.method,
    auth,
    "me-preferences-cross-site"
  );
  if (crossSite !== null) throw crossSite;
  const change = parsePreferencesChange(
    await readBoundedJsonBody(req, MAX_BODY_BYTES, {
      route: "me-preferences",
    })
  );
  const preferences = await store();
  await changeMePreferences(preferences, auth.userId, change);
  return respondMutation(
    "Preferences saved.",
    await readMePreferences(preferences, auth.userId),
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});
