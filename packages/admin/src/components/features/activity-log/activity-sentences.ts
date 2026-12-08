/**
 * What a row says happened, after who did it: "signed in", "gave Omar Haddad
 * the role Editor", "published “Gift cards are back”", "upgraded the
 * database".
 *
 * One phrase per kind core writes: each security kind, each settings area,
 * content rows by their event, agents' reads and each kind of system run. A
 * kind this build has no phrase for, a plugin's or one a newer server
 * writes, is never blank or a code: it reads as the actor and the kind's own
 * label, which the read sends with every row ("Sara Malik · Roles changed").
 *
 * Pure.
 *
 * @module components/features/activity-log/activity-sentences
 */

import type { ActivityLogItem, ActivityLogTarget } from "./activity-log-types";

/** Where a row's target leads, before the screen turns it into an address. */
export type TargetRef =
  | { kind: "entry"; slug: string; id: string; locale?: string }
  | { kind: "single"; slug: string; locale?: string }
  | { kind: "collection"; slug: string }
  | { kind: "user"; id: string }
  | { kind: "key"; id: string };

/** The thing a sentence names. */
export interface SentenceTarget {
  text: string;
  /** Quoted: an entry's or a release's title. */
  quoted: boolean;
  /** Where it leads while it exists. */
  ref?: TargetRef;
  /** It no longer exists: drawn plain and quiet, never linked. */
  gone: boolean;
}

/** What happened, after the actor. */
export type Sentence =
  | {
      kind: "phrase";
      verb: string;
      target?: SentenceTarget;
      tail?: string;
    }
  /** No phrase for this kind: the kind's own label, from the read. */
  | { kind: "label"; label: string };

/** What the sentences need to name a collection or a Single. */
export interface SentenceNames {
  collection: (slug: string) => string;
  /** A role's name by its id, where the reader may list roles. */
  role?: (id: string) => string | undefined;
}

/**
 * The role a role change names: its name where the reader may list roles,
 * else its slug made readable ("content-editor" as "Content editor"), the
 * one name the row keeps.
 */
export function roleWords(
  facts: Record<string, unknown> | undefined,
  names: SentenceNames
): string | undefined {
  const id = textFact(facts, "roleId");
  const named = id ? names.role?.(id) : undefined;
  if (named) return named;
  const slug = textFact(facts, "role");
  if (!slug) return undefined;
  const words = slug.replace(/[-_]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : slug;
}

/** Each content event's verb. */
const EVENT_VERBS: Readonly<Record<string, string>> = {
  created: "created",
  saved: "saved",
  published: "published",
  unpublished: "unpublished",
  deleted: "deleted",
};

/** A content row's verb from its stored action, for a row naming no event. */
const ACTION_VERBS: Readonly<Record<string, string>> = {
  create: "created",
  update: "updated",
  delete: "deleted",
  read: "read",
};

/** Each kind of system run's phrase. */
const RUN_PHRASES: Readonly<Record<string, string>> = {
  "database-upgrade": "upgraded the database",
  seed: "loaded sample content",
  // The first start's seed: permissions and the first account, never content.
  "site-setup": "set up the site’s permissions",
  "schema-sync": "applied schema changes",
  "plugin-start": "wrote its start-up settings",
  import: "ran an import",
  "system-write": "wrote to the site’s data",
  job: "ran a background job",
  "scheduled-run": "ran a scheduled release",
};

/** The settings areas whose rows are worded "changed <area>". */
const SETTINGS_AREAS: ReadonlySet<string> = new Set([
  "email-providers",
  "email-templates",
  "settings",
  "content-releases",
  "email-deliveries",
  "system-runs",
  "background-jobs",
]);

/** A settings change's verb, by its stored action. */
const SETTINGS_VERBS: Readonly<Record<string, string>> = {
  create: "added to",
  update: "changed",
  delete: "removed from",
};

function phrase(
  verb: string,
  target?: SentenceTarget,
  tail?: string
): Sentence {
  return {
    kind: "phrase",
    verb,
    ...(target ? { target } : {}),
    ...(tail ? { tail } : {}),
  };
}

function textFact(
  facts: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const value = facts?.[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** One kind of target, as the read sends it. */
type TargetOf<K extends ActivityLogTarget["kind"]> = ActivityLogTarget & {
  kind: K;
};

/** What names a target: the row, and its collection's label where it has one. */
type TargetNamer<K extends ActivityLogTarget["kind"]> = (
  item: ActivityLogItem,
  target: TargetOf<K>,
  collection: string | undefined
) => SentenceTarget;

/** The collection, Single or settings area a target names, where it names one. */
export function targetSlugOf(
  target: ActivityLogTarget | null
): string | undefined {
  return target && "slug" in target ? target.slug : undefined;
}

/**
 * The language a row changed, for a link that opens that translation rather
 * than the default language's.
 */
function languageOf(item: ActivityLogItem): { locale?: string } {
  return item.locale ? { locale: item.locale } : {};
}

/** "an entry in Blog posts": an entry named by its collection alone. */
function entryIn(collection: string | undefined): string {
  return `an entry in ${collection ?? "a collection"}`;
}

/** A target that exists, linked to `ref` where it has one. */
function live(
  text: string,
  quoted: boolean,
  ref: TargetRef | undefined
): SentenceTarget {
  return { text, quoted, gone: false, ...(ref ? { ref } : {}) };
}

/** A target that no longer exists: plain, quiet and never linked. */
function goneTarget(text: string): SentenceTarget {
  return { text, quoted: false, gone: true };
}

/**
 * A person or key by name while it exists, `unnamed` for one that exists
 * with no name set, and `deleted` only where the read says it no longer
 * exists: a missing name is never taken to mean a deletion.
 */
function namedTarget(
  target: TargetOf<"user" | "key">,
  words: { unnamed: string; deleted: string },
  ref: (id: string) => TargetRef
): SentenceTarget {
  if (target.exists === false) return goneTarget(target.label ?? words.deleted);
  return live(target.label || words.unnamed, false, ref(target.id));
}

/** How each kind of target is named. */
const TARGET_NAMERS: {
  readonly [K in ActivityLogTarget["kind"]]: TargetNamer<K>;
} = {
  entry: (item, target, collection) => {
    // Only the read's own deletion mark says an entry is gone.
    if (!target.exists) return goneTarget(entryIn(collection));
    const ref: TargetRef = {
      kind: "entry",
      slug: target.slug,
      id: target.id,
      ...languageOf(item),
    };
    return target.label
      ? live(target.label, true, ref)
      : live(entryIn(collection), false, ref);
  },
  // A Single is replaced rather than removed, so it is never gone.
  single: (item, target, collection) =>
    live(target.label || collection || "a Single", false, {
      kind: "single",
      slug: target.slug,
      ...languageOf(item),
    }),
  // A security row and an agent's read are about the collection itself. A
  // content row naming only a collection is about an entry the read left
  // out, closed to the reader: named by its collection, never linked, and
  // not drawn as gone, which only the read's own deletion mark says.
  collection: (item, target, collection) =>
    (item.record === "security" || item.kind.id === "agent-read") &&
    target.slug !== ""
      ? live(collection ?? target.slug, false, {
          kind: "collection",
          slug: target.slug,
        })
      : { text: entryIn(collection), quoted: false, gone: false },
  settings: item => live(item.kind.label, false, undefined),
  user: (_item, target) =>
    namedTarget(
      target,
      { unnamed: "a person with no name set", deleted: "a deleted user" },
      id => ({ kind: "user", id })
    ),
  key: (_item, target) =>
    namedTarget(
      target,
      { unnamed: "an API key with no name", deleted: "a deleted API key" },
      id => ({ kind: "key", id })
    ),
};

/**
 * The thing a row is about, as the sentence names it. A deleted entry, and a
 * content row whose entry the read left out, reads "an entry in <collection>"
 * and is never linked: the read keeps no title for a document that is gone.
 */
function sentenceTarget(
  item: ActivityLogItem,
  names: SentenceNames
): SentenceTarget | undefined {
  const target = item.target;
  if (!target) return undefined;
  const slug = targetSlugOf(target);
  const collection = slug ? names.collection(slug) : undefined;
  // The namer is chosen by the target's own kind, so it is the one for it.
  const namer = TARGET_NAMERS[target.kind] as TargetNamer<typeof target.kind>;
  return namer(item, target, collection);
}

/** What a security row's phrase is built from. */
interface SecurityParts {
  /** The person the row is about, when it names one. */
  person: SentenceTarget | undefined;
  target: SentenceTarget | undefined;
  /** The role a role change names, when it does. */
  role: string | undefined;
  /** The file format an export was written in, when the row says. */
  format: string | undefined;
}

/** A phrase about a person, or a plainer one when the row names none. */
function aboutPerson(
  parts: SecurityParts,
  withPerson: (person: SentenceTarget) => Sentence,
  without: string
): Sentence {
  return parts.person ? withPerson(parts.person) : phrase(without);
}

/** "made a preview link to <target>", or the phrase alone when it names none. */
function toTarget(verb: string, target: SentenceTarget | undefined): Sentence {
  return target ? phrase(`${verb} to`, target) : phrase(verb);
}

/** Each of core's security kinds' phrase. */
const SECURITY_PHRASES: Readonly<
  Record<string, (parts: SecurityParts) => Sentence>
> = {
  "login-succeeded": () => phrase("signed in"),
  "login-failed": parts =>
    aboutPerson(
      parts,
      person => phrase("tried to sign in to", person, "’s account"),
      "tried to sign in"
    ),
  "password-changed": parts =>
    aboutPerson(
      parts,
      person => phrase("changed the password of", person),
      "changed a password"
    ),
  "csrf-failed": () => phrase("had a request blocked as cross-site"),
  "preview-link-minted": ({ target }) =>
    toTarget("made a preview link", target),
  "preview-link-revoked": ({ target }) =>
    toTarget("revoked a preview link", target),
  "preview-links-revoked": ({ target }) =>
    toTarget("revoked preview links", target),
  "role-assigned": ({ role, ...parts }) => {
    const named = role ? ` the role ${role}` : " a role";
    return aboutPerson(
      { role, ...parts },
      person => phrase("gave", person, named),
      `gave${named}`
    );
  },
  "role-revoked": ({ role, ...parts }) => {
    const named = role ? `the role ${role}` : "a role";
    return aboutPerson(
      { role, ...parts },
      person => phrase(`took ${named} from`, person),
      `took away ${named}`
    );
  },
  "api-key-created": ({ target }) => phrase("made the API key", target),
  "api-key-updated": ({ target }) => phrase("changed the API key", target),
  "api-key-revoked": ({ target }) => phrase("revoked the API key", target),
  "collection-super-admin-access-changed": ({ target }) =>
    phrase("changed owners’ access to", target),
  "file.downloaded": ({ target }) =>
    phrase("downloaded a private file from", target),
  "user-deleted": () => phrase("deleted a user"),
  "audit-retention-changed": () => phrase("noticed a new retention window"),
  "activity-log-exported": ({ format }) =>
    phrase(
      format
        ? `exported the activity log as ${format.toUpperCase()}`
        : "exported the activity log"
    ),
};

/** A security row's phrase, by its kind; undefined for a kind with none. */
function securitySentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined,
  names: SentenceNames
): Sentence | undefined {
  const kind = item.kind.id;
  if (!Object.hasOwn(SECURITY_PHRASES, kind)) return undefined;
  return SECURITY_PHRASES[kind]({
    person: item.target?.kind === "user" ? target : undefined,
    target,
    role: roleWords(item.facts, names),
    format: textFact(item.facts, "format"),
  });
}

/** A settings area's row: a run, a search, or a change to the area. */
function settingsSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  const { action } = item.what;
  if (action === "run") {
    const run = textFact(item.facts, "run");
    return run !== undefined && Object.hasOwn(RUN_PHRASES, run)
      ? phrase(RUN_PHRASES[run])
      : undefined;
  }
  if (!SETTINGS_AREAS.has(item.kind.id)) return undefined;
  if (item.kind.id === "email-deliveries") {
    const operation = textFact(item.facts, "operation");
    if (operation === "retry") return phrase("sent a queued email again");
    if (operation === "cancel") return phrase("cancelled a queued email");
    if (action === "read") return phrase("searched the email delivery log");
    return undefined;
  }
  const verb = Object.hasOwn(SETTINGS_VERBS, action)
    ? SETTINGS_VERBS[action]
    : undefined;
  return verb === undefined ? undefined : phrase(verb, target);
}

/** A content row's phrase: its event's verb and its entry or Single. */
function contentSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  const { event, action } = item.what;
  const verb =
    event !== undefined && Object.hasOwn(EVENT_VERBS, event)
      ? EVENT_VERBS[event]
      : Object.hasOwn(ACTION_VERBS, action)
        ? ACTION_VERBS[action]
        : undefined;
  return verb === undefined ? undefined : phrase(verb, target);
}

/** What happened in `item`, after the actor. */
export function sentenceOf(
  item: ActivityLogItem,
  names: SentenceNames
): Sentence {
  const target = sentenceTarget(item, names);
  const found =
    item.record === "security"
      ? securitySentence(item, target, names)
      : item.kind.id === "agent-read"
        ? phrase("read entries in", target)
        : item.kind.id === "collection" || item.kind.id === "single"
          ? contentSentence(item, target)
          : settingsSentence(item, target);
  return found ?? { kind: "label", label: item.kind.label };
}

/** The sentence's words alone, the target quoted where it is a title. */
export function sentenceText(sentence: Sentence): string {
  if (sentence.kind === "label") return `· ${sentence.label}`;
  const target = sentence.target
    ? ` ${sentence.target.quoted ? `“${sentence.target.text}”` : sentence.target.text}`
    : "";
  return `${sentence.verb}${target}${sentence.tail ?? ""}`;
}
