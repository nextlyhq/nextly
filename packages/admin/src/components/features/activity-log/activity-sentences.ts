/**
 * What a row says happened, after who did it: "signed in", "gave Omar Haddad
 * the role Editor", "published “Gift cards are back”", "upgraded the
 * database".
 *
 * One phrase per kind core writes: each security kind, each settings area,
 * content rows by their event, agents' reads and each kind of system run.
 * A change lists the fields it moved by name, never a value, and a count is
 * said in words ("after 5 failed deliveries in a row"). A
 * kind this build has no phrase for, a plugin's or one a newer server
 * writes, is never blank or a code: it reads as the actor and the kind's own
 * label, which the read sends with every row ("Sara Malik · Roles changed").
 *
 * Pure.
 *
 * @module components/features/activity-log/activity-sentences
 */

import {
  AI_ACCESS_LEVEL_LABELS,
  AI_APP_CONNECTORS_LABELS,
} from "nextly/ai-contract";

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

/** A count a row keeps, or undefined where it keeps none. */
function countFact(
  facts: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  const value = facts?.[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

/** A list of names a row keeps; empty where it keeps none. */
function namesFact(
  facts: Record<string, unknown> | undefined,
  key: string
): string[] {
  const value = facts?.[key];
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

/** "1 failed delivery", "5 failed deliveries". */
function counted(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

/** The field names whose words are not the name's own. */
const FIELD_WORDS: Readonly<Record<string, string>> = {
  url: "URL",
  eventTypes: "events",
  // A webhook's staging switch, by the label its page gives it.
  sendFromStaging: "“Send from this staging site”",
};

/** A field's name as a sentence lists it: "emailVerified" as "email verified". */
function fieldWords(name: string): string {
  if (Object.hasOwn(FIELD_WORDS, name)) return FIELD_WORDS[name];
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words === "" ? name : words;
}

/** ": URL, headers", the fields a change moved; undefined for none. */
function fieldsTail(fields: readonly string[]): string | undefined {
  return fields.length > 0
    ? `: ${fields.map(fieldWords).join(", ")}`
    : undefined;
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
  /** The row's declared facts: field names, counts, how it came to be. */
  facts: Record<string, unknown> | undefined;
}

/** A phrase about a person, or a plainer one when the row names none. */
function aboutPerson(
  parts: SecurityParts,
  withPerson: (person: SentenceTarget) => Sentence,
  without: string
): Sentence {
  return parts.person ? withPerson(parts.person) : phrase(without);
}

/** "created the permission delete-widgets", or a permission when the row names none. */
function permissionPhrase(
  verb: string,
  facts: Record<string, unknown> | undefined
): string {
  const slug = textFact(facts, "permission");
  return slug ? `${verb} the permission ${slug}` : `${verb} a permission`;
}

/** "made a preview link to <target>", or the phrase alone when it names none. */
function toTarget(verb: string, target: SentenceTarget | undefined): Sentence {
  return target ? phrase(`${verb} to`, target) : phrase(verb);
}

/**
 * How an account a person made for themselves came to be, by its `via`:
 * the row names them as both who acted and the account, so the sentence
 * names them once.
 */
const SELF_MADE: Readonly<Record<string, string>> = {
  signup: "signed up",
  external: "joined through a login provider",
  setup: "set up the site’s first account",
};

/** "the role Editor", or `fallback` where the row names no role. */
function theRole(role: string | undefined, fallback: string): string {
  return role ? `the role ${role}` : fallback;
}

/**
 * What a role change moved: its own details by name, and "inherited roles"
 * where the roles it inherits moved, never which.
 */
function roleChangeTail(facts: Record<string, unknown> | undefined) {
  const inherits =
    namesFact(facts, "inheritsAdded").length > 0 ||
    namesFact(facts, "inheritsRemoved").length > 0;
  return fieldsTail([
    ...namesFact(facts, "changed"),
    ...(inherits ? ["inherited roles"] : []),
  ]);
}

/** ": 3 given, 1 taken away", how many permissions a save gave and took. */
function permissionsTail(
  facts: Record<string, unknown> | undefined
): string | undefined {
  const given = namesFact(facts, "added").length;
  const taken = namesFact(facts, "removed").length;
  const parts = [
    ...(given > 0
      ? [`${counted(given, "permission", "permissions")} given`]
      : []),
    ...(taken > 0
      ? [`${counted(taken, "permission", "permissions")} taken away`]
      : []),
  ];
  return parts.length > 0 ? `: ${parts.join(", ")}` : undefined;
}

/** ", held by 4 people", how many held a deleted role. */
function holdersTail(
  facts: Record<string, unknown> | undefined
): string | undefined {
  const holders = countFact(facts, "holders");
  if (holders === undefined) return undefined;
  return holders === 0
    ? ", held by nobody"
    : `, held by ${counted(holders, "person", "people")}`;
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
  "user-created": parts => {
    const via = textFact(parts.facts, "via");
    if (via !== undefined && Object.hasOwn(SELF_MADE, via)) {
      return phrase(SELF_MADE[via]);
    }
    return aboutPerson(
      parts,
      person => phrase("added", person),
      "added a user"
    );
  },
  "user-invited": parts =>
    aboutPerson(parts, person => phrase("invited", person), "invited a user"),
  // Taken up by the person the invitation was for, who is who acted.
  "user-invite-accepted": () => phrase("accepted their invitation"),
  "user-updated": parts => {
    const tail = fieldsTail(namesFact(parts.facts, "changed"));
    return parts.person
      ? phrase("changed the details of", parts.person, tail)
      : phrase("changed a user’s details", undefined, tail);
  },
  "user-deactivated": parts =>
    aboutPerson(
      parts,
      person => phrase("deactivated", person),
      "deactivated a user"
    ),
  "user-reactivated": parts =>
    aboutPerson(
      parts,
      person => phrase("reactivated", person),
      "reactivated a user"
    ),
  "role-created": ({ role }) => phrase(`created ${theRole(role, "a role")}`),
  "role-updated": ({ role, facts }) =>
    phrase(
      `changed ${theRole(role, "a role")}`,
      undefined,
      roleChangeTail(facts)
    ),
  "role-permissions-changed": ({ role, facts }) =>
    phrase(
      `changed the permissions of ${theRole(role, "a role")}`,
      undefined,
      permissionsTail(facts)
    ),
  "role-deleted": ({ role, facts }) =>
    phrase(`deleted ${theRole(role, "a role")}`, undefined, holdersTail(facts)),
  "file.uploaded": ({ target, facts }) =>
    textFact(facts, "outcome") === "rejected"
      ? phrase("had a private file rejected in", target)
      : phrase("uploaded a private file to", target),
  "permission-created": ({ facts }) =>
    phrase(permissionPhrase("created", facts)),
  "permission-updated": ({ facts }) =>
    phrase(permissionPhrase("changed", facts)),
  "permission-deleted": ({ facts }) =>
    phrase(permissionPhrase("deleted", facts)),
  "identity-unlinked": ({ facts, ...parts }) => {
    const provider = textFact(facts, "provider");
    const what = provider
      ? `unlinked the sign-in provider ${provider}`
      : "unlinked a sign-in provider";
    return aboutPerson(
      { facts, ...parts },
      person => phrase(`${what} from`, person),
      what
    );
  },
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
    facts: item.facts,
  });
}

/**
 * The name a settings row stored for what it is about (a webhook's name, a
 * content type's label), as the sentence's target: never linked, and not
 * drawn as gone, since the row cannot say whether it still exists. Undefined
 * for a row that stored none, an old one, whose sentence says "a webhook".
 */
function storedName(item: ActivityLogItem): SentenceTarget | undefined {
  const target = item.target;
  return target?.kind === "settings" && target.label
    ? live(target.label, false, undefined)
    : undefined;
}

/**
 * A phrase about the thing a settings row is about: `named` followed by its
 * name ("deleted the webhook" Order sync), or `unnamed` where the row stored
 * none ("deleted a webhook").
 */
function aboutNamed(
  name: SentenceTarget | undefined,
  named: string,
  unnamed: string,
  tail?: string
): Sentence {
  return name ? phrase(named, name, tail) : phrase(unnamed, undefined, tail);
}

/**
 * Each thing done to a webhook endpoint beyond a plain change of its fields,
 * by the row's `operation`, naming the endpoint by the name its row stored
 * ("a webhook" where it stored none); the counts are the row's own.
 */
const WEBHOOK_OPERATIONS: Readonly<
  Record<
    string,
    (
      facts: Record<string, unknown> | undefined,
      name: SentenceTarget | undefined
    ) => Sentence
  >
> = {
  // The site's own switch-off keeps how many deliveries failed in a row,
  // which a person's does not.
  "switched-off": (facts, name) => {
    const failures = countFact(facts, "failures");
    return aboutNamed(
      name,
      "switched off the webhook",
      "switched off a webhook",
      failures === undefined
        ? undefined
        : ` after ${counted(failures, "failed delivery", "failed deliveries")} in a row`
    );
  },
  "switched-on": (_facts, name) =>
    aboutNamed(name, "switched on the webhook", "switched on a webhook"),
  "missed-resent": (facts, name) => {
    const resent = countFact(facts, "resent");
    if (resent === undefined) {
      return aboutNamed(
        name,
        "resent the missed events of the webhook",
        "resent a webhook’s missed events"
      );
    }
    const events = counted(resent, "missed event", "missed events");
    return aboutNamed(
      name,
      `resent ${events} to the webhook`,
      `resent ${events} to a webhook`
    );
  },
  "missed-declined": (_facts, name) =>
    aboutNamed(
      name,
      "declined to resend the missed events of the webhook",
      "declined to resend a webhook’s missed events"
    ),
  "secret-rotated": (_facts, name) =>
    aboutNamed(
      name,
      "rotated the signing secret of the webhook",
      "rotated a webhook’s signing secret"
    ),
  "old-secrets-expired": (_facts, name) =>
    aboutNamed(
      name,
      "expired the old signing secrets of the webhook",
      "expired a webhook’s old signing secrets"
    ),
};

/**
 * A webhook endpoint's change: a named operation, with any other field a
 * switch moved alongside it, or its fields changed, listed by name.
 */
function webhookUpdateSentence(item: ActivityLogItem): Sentence {
  const fields = item.changedFields ?? [];
  const name = storedName(item);
  const operation = textFact(item.facts, "operation");
  if (
    operation === undefined ||
    !Object.hasOwn(WEBHOOK_OPERATIONS, operation)
  ) {
    return aboutNamed(
      name,
      "changed the webhook",
      "changed a webhook",
      fieldsTail(fields)
    );
  }
  const done = WEBHOOK_OPERATIONS[operation](item.facts, name);
  // The switch is the operation itself; any other field moved with it.
  const others = fields.filter(field => field !== "enabled");
  if (done.kind !== "phrase" || done.tail || others.length === 0) return done;
  return phrase(
    done.verb,
    done.target,
    ` and changed its ${others.map(fieldWords).join(", ")}`
  );
}

/**
 * A webhook endpoint's row: added, deleted, switched off or on, its missed
 * events resent or declined, its secret turned over, or its fields changed.
 */
function webhookSentence(item: ActivityLogItem): Sentence | undefined {
  const name = storedName(item);
  switch (item.what.action) {
    case "create":
      return aboutNamed(name, "added the webhook", "added a webhook");
    case "delete":
      return aboutNamed(name, "deleted the webhook", "deleted a webhook");
    case "update":
      return webhookUpdateSentence(item);
    default:
      return undefined;
  }
}

/** Each kind of type a Schema Builder save names, by its `kind` fact. */
const SCHEMA_TYPES: Readonly<Record<string, string>> = {
  collection: "collection",
  single: "Single",
  component: "component",
};

/**
 * The type a save names: "the collection" followed by its stored name, or
 * "a collection" where the row stored none.
 */
interface SchemaType {
  words: string;
  name: SentenceTarget | undefined;
}

/** The change-list entry a save keeps for "its fields moved", apart from its settings. */
const SCHEMA_FIELDS_MOVED = "fields";

/**
 * What a save moved: its fields counted by what happened to them ("2 fields
 * added"), or "field order" where they only moved; and its own settings,
 * by name.
 */
function schemaChanges(item: ActivityLogItem): {
  fields: string[];
  settings: string[];
} {
  const counts = (
    [
      ["fieldsAdded", "added"],
      ["fieldsRemoved", "removed"],
      ["fieldsChanged", "changed"],
    ] as const
  ).flatMap(([key, done]) => {
    const n = namesFact(item.facts, key).length;
    return n > 0 ? [`${counted(n, "field", "fields")} ${done}`] : [];
  });
  const listed = item.changedFields ?? [];
  const moved = listed.includes(SCHEMA_FIELDS_MOVED) ? ["field order"] : [];
  return {
    fields: counts.length > 0 ? counts : moved,
    settings: listed
      .filter(name => name !== SCHEMA_FIELDS_MOVED)
      .map(fieldWords),
  };
}

/**
 * A changed type: "changed the collection Post: 2 fields added; settings:
 * status", or "changed the settings of the collection Post: status" where
 * only they moved.
 */
function schemaChangeSentence(
  item: ActivityLogItem,
  type: SchemaType
): Sentence {
  const { fields, settings } = schemaChanges(item);
  if (fields.length === 0 && settings.length > 0) {
    return phrase(
      `changed the settings of ${type.words}`,
      type.name,
      `: ${settings.join(", ")}`
    );
  }
  const settingsPart =
    settings.length > 0 ? `; settings: ${settings.join(", ")}` : "";
  return phrase(
    `changed ${type.words}`,
    type.name,
    fields.length > 0 ? `: ${fields.join(", ")}${settingsPart}` : undefined
  );
}

/**
 * A Schema Builder save: a collection, Single or component created, deleted
 * or changed, named by what kind it is and the name its row stored ("the
 * collection Post"), or by its kind alone where it stored none.
 */
function schemaSentence(item: ActivityLogItem): Sentence | undefined {
  const kind = textFact(item.facts, "kind");
  const noun =
    kind !== undefined && Object.hasOwn(SCHEMA_TYPES, kind)
      ? SCHEMA_TYPES[kind]
      : "content type";
  const name = storedName(item);
  const type: SchemaType = {
    words: name ? `the ${noun}` : `a ${noun}`,
    name,
  };
  switch (item.what.action) {
    case "create":
      return phrase(`created ${type.words}`, type.name);
    case "delete":
      return phrase(`deleted ${type.words}`, type.name);
    case "update":
      return schemaChangeSentence(item, type);
    default:
      return undefined;
  }
}

/** Work on the email delivery log: a queued email retried or cancelled, a search. */
function emailDeliverySentence(item: ActivityLogItem): Sentence | undefined {
  const operation = textFact(item.facts, "operation");
  if (operation === "retry") return phrase("sent a queued email again");
  if (operation === "cancel") return phrase("cancelled a queued email");
  if (item.what.action === "read") {
    return phrase("searched the email delivery log");
  }
  return undefined;
}

/** How an operation's run ended, as its sentence says it. */
const RUN_OUTCOME_WORDS: Readonly<Record<string, string>> = {
  done: "done",
  refused: "refused",
  "out-of-date": "out of date",
  held: "held for approval",
  failed: "failed",
  unknown: "may have finished",
};

/** Why a run was refused, by its stored code, in a word or two. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  ACTING_PERSON_NOT_PERMITTED: "forbidden",
  OPERATION_NEEDS_PERSON: "no one to act as",
  OPERATION_NOT_TRUSTED: "not trusted",
  OPERATION_DOOR_REFUSED: "wrong door",
  APPROVALS_NOT_AVAILABLE: "approvals not available",
  INVALID_INPUT: "invalid input",
};

/** Why a tool call was refused, in the same words, by the codes a tool answers with. */
const CALL_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  FORBIDDEN: "forbidden",
  AUTH_REQUIRED: "no longer signed in",
  NOT_FOUND: "not found",
  VALIDATION_ERROR: "invalid input",
  RATE_LIMITED: "limit reached",
};

/** What the row of an agent's tool call is filed under, with the operations' runs. */
const TOOL_CALLS = "operation-runs";

/**
 * ": done", ": refused (forbidden)", ": held for approval": how a run ended,
 * and for a refusal why, where the row says and the reason has words here.
 */
function runOutcomeTail(
  facts: Record<string, unknown> | undefined,
  refusals: Readonly<Record<string, string>> = REFUSAL_WORDS
): string | undefined {
  const outcome = textFact(facts, "outcome");
  if (outcome === undefined || !Object.hasOwn(RUN_OUTCOME_WORDS, outcome)) {
    return undefined;
  }
  const reason = textFact(facts, "reason");
  const why =
    outcome === "refused" &&
    reason !== undefined &&
    Object.hasOwn(refusals, reason)
      ? ` (${refusals[reason]})`
      : "";
  return `: ${RUN_OUTCOME_WORDS[outcome]}${why}`;
}

/**
 * An operation's run: "ran users.invite: done", named by the operation's
 * ID, or by its command words where the row kept no ID.
 */
function operationRunSentence(item: ActivityLogItem): Sentence {
  const id = textFact(item.facts, "operation");
  const name = id ? live(id, false, undefined) : storedName(item);
  return name
    ? phrase("ran", name, runOutcomeTail(item.facts))
    : phrase("ran an operation", undefined, runOutcomeTail(item.facts));
}

/**
 * An agent's call of one of the site's tools, a read or a change: "called
 * get_review_state: done", "called submit_for_review: refused (forbidden)",
 * "called submit_for_review: may have finished". Always how it ended, so a
 * refused read never reads as one that was made. A row that names no tool is of
 * a call to one the site hasn't got, told by the request it kept, or says how
 * many more calls were refused than have rows. Undefined for any other row.
 */
function toolCallSentence(item: ActivityLogItem): Sentence | undefined {
  const { facts, target } = item;
  if (target?.kind !== "settings" || target.slug !== TOOL_CALLS) {
    return undefined;
  }
  const more = countFact(facts, "furtherRefused");
  if (more !== undefined) {
    return phrase(`had ${counted(more, "more call", "more calls")} refused`);
  }
  const tool = textFact(facts, "tool");
  const tail = runOutcomeTail(facts, CALL_REFUSAL_WORDS);
  if (tool !== undefined) {
    return phrase("called", live(tool, false, undefined), tail);
  }
  return textFact(facts, "requestId") === undefined
    ? undefined
    : phrase("called a tool the site doesn’t have", undefined, tail);
}

/**
 * A change of an AI setting, with the two levels or choices the row keeps:
 * "changed AI access from Off to Drafts", "changed who may connect AI apps
 * from Built-in roles to Chosen roles". One this admin does not know is left
 * out rather than shown as its id. And connections someone ended: "revoked 3
 * connected apps and devices".
 */
function aiAccessSentence(item: ActivityLogItem): Sentence | undefined {
  if (textFact(item.facts, "setting") === "connected-apps-and-devices") {
    const ended = countFact(item.facts, "ended") ?? 0;
    return phrase(
      ended > 1
        ? `revoked ${counted(ended, "connected app or device", "connected apps and devices")}`
        : "revoked a connected app or device"
    );
  }
  // Core's own names (`nextly/ai-contract`), never a copy.
  const connectors = textFact(item.facts, "setting") === "who-may-connect";
  const labels: Readonly<Record<string, string>> = connectors
    ? AI_APP_CONNECTORS_LABELS
    : AI_ACCESS_LEVEL_LABELS;
  const named = (key: "from" | "to") => {
    const id = textFact(item.facts, key);
    return id !== undefined && Object.hasOwn(labels, id)
      ? labels[id]
      : undefined;
  };
  const from = named("from");
  const to = named("to");
  const tail =
    to === undefined
      ? undefined
      : from === undefined
        ? ` to ${to}`
        : ` from ${from} to ${to}`;
  return phrase(
    "changed",
    live(
      connectors ? "who may connect AI apps" : item.kind.label,
      false,
      undefined
    ),
    tail
  );
}

/**
 * A plugin's email to the site's owners, sent by the System, or an owner
 * turning one of a plugin's emails off or on: "emailed 2 owners: AI tools:
 * AI providers changed", "turned off the owners' email AI tools: AI providers
 * changed". Named by the title the row stored, which is the plugin's label
 * and the event's label, never the email's own words.
 */
function pluginOwnerEmailSentence(item: ActivityLogItem): Sentence | undefined {
  const name = storedName(item);
  if (item.what.action === "run") {
    const recipients = countFact(item.facts, "recipients");
    const verb =
      recipients === undefined
        ? "emailed the owners"
        : `emailed ${counted(recipients, "owner", "owners")}`;
    return name ? phrase(`${verb}:`, name) : phrase(verb);
  }
  const enabled = item.facts?.enabled;
  // A row that kept no choice still says what it was about.
  if (typeof enabled !== "boolean") {
    return aboutNamed(
      name,
      "changed the owners' email",
      "changed an owners' email"
    );
  }
  return aboutNamed(
    name,
    enabled ? "turned on the owners' email" : "turned off the owners' email",
    enabled ? "turned on an owners' email" : "turned off an owners' email"
  );
}

/**
 * The settings areas whose rows say more than "changed <area>", each with
 * its own sentence: the delivery log's work, a webhook endpoint's change,
 * a Schema Builder save, the site's own settings and an operation's run.
 */
const AREA_SENTENCES: Readonly<
  Record<string, (item: ActivityLogItem) => Sentence | undefined>
> = {
  "email-deliveries": emailDeliverySentence,
  webhooks: webhookSentence,
  schema: schemaSentence,
  "operation-runs": operationRunSentence,
  settings: siteSettingsSentence,
  "ai-access": aiAccessSentence,
  "plugin-super-admin-emails": pluginOwnerEmailSentence,
};

/** " after 3 attempts", from the count a job's row keeps; none without one. */
function attemptsTail(
  facts: Record<string, unknown> | undefined
): string | undefined {
  const attempts = countFact(facts, "attempts");
  return attempts === undefined || attempts === 0
    ? undefined
    : ` after ${counted(attempts, "attempt", "attempts")}`;
}

/** What one person's action on a job or a release reads from its row. */
type OperationWords = (
  facts: Record<string, unknown> | undefined,
  name: SentenceTarget | undefined,
  names: SentenceNames
) => Sentence;

/**
 * A person's Retry or Cancel of a background job, by the row's `operation`,
 * naming the job by the type its row stored ("a background job" without).
 */
const JOB_OPERATIONS: Readonly<Record<string, OperationWords>> = {
  retried: (facts, name) =>
    aboutNamed(
      name,
      "retried the background job",
      "retried a background job",
      attemptsTail(facts)
    ),
  cancelled: (facts, name) =>
    aboutNamed(
      name,
      "cancelled the background job",
      "cancelled a background job",
      attemptsTail(facts)
    ),
  "cancel-requested": (_facts, name) =>
    aboutNamed(
      name,
      "asked the running background job",
      "asked a running background job",
      " to stop after this attempt"
    ),
};

/**
 * The member a release's row names (`member`): "an entry in Blog posts", or a
 * Single by its name. Never its title: the row keeps none.
 */
function releaseMemberWords(
  facts: Record<string, unknown> | undefined,
  names: SentenceNames
): string {
  const named = facts?.member;
  const member =
    named !== null && typeof named === "object"
      ? (named as Record<string, unknown>)
      : {};
  const slug = textFact(member, "scopeSlug");
  if (textFact(member, "scopeKind") === "single") {
    return slug ? names.collection(slug) : "a Single";
  }
  return entryIn(slug ? names.collection(slug) : undefined);
}

/**
 * The document an agent's call named (`member`), as a target the details link:
 * "an entry in Blog posts", a Single by its name, or the collection alone.
 * Undefined where the row names none, and for any other kind of row.
 */
export function calledDocumentOf(
  item: ActivityLogItem,
  names: Pick<SentenceNames, "collection">
):
  | { kind: "entry" | "single" | "collection"; target: SentenceTarget }
  | undefined {
  const member = item.facts?.member;
  if (
    textFact(item.facts, "tool") === undefined ||
    member === null ||
    typeof member !== "object"
  ) {
    return undefined;
  }
  const named = member as Record<string, unknown>;
  const slug = textFact(named, "scopeSlug");
  if (slug === undefined) return undefined;
  const collection = names.collection(slug);
  if (textFact(named, "scopeKind") === "single") {
    return {
      kind: "single",
      target: live(collection, false, { kind: "single", slug }),
    };
  }
  const id = textFact(named, "entryId");
  return id === undefined
    ? {
        kind: "collection",
        target: live(collection, false, { kind: "collection", slug }),
      }
    : {
        kind: "entry",
        target: live(entryIn(collection), false, { kind: "entry", slug, id }),
      };
}

/** "the release" with its stored name, "a release" without: `verb` around it. */
const aboutRelease = (
  name: SentenceTarget | undefined,
  verb: string,
  tail?: string
): Sentence =>
  aboutNamed(name, `${verb} the release`, `${verb} a release`, tail);

/**
 * A person's change to a release, by the row's `operation`, naming the
 * release by the title its row stored ("a release" without).
 */
const RELEASE_OPERATIONS: Readonly<Record<string, OperationWords>> = {
  scheduled: (_facts, name) => aboutRelease(name, "scheduled"),
  rescheduled: (_facts, name) => aboutRelease(name, "rescheduled"),
  "publish-now": (_facts, name) =>
    aboutRelease(name, "asked for", " to publish now"),
  cancelled: (_facts, name) => aboutRelease(name, "cancelled"),
  "member-added": (facts, name, names) =>
    aboutRelease(name, `added ${releaseMemberWords(facts, names)} to`),
  "member-removed": (facts, name, names) =>
    aboutRelease(name, `took ${releaseMemberWords(facts, names)} out of`),
  "member-action-changed": (facts, name, names) => {
    const named = facts?.member;
    const action =
      named !== null && typeof named === "object"
        ? textFact(named as Record<string, unknown>, "action")
        : undefined;
    const done = action === "unpublish" ? "unpublished" : "published";
    return aboutRelease(
      name,
      `set ${releaseMemberWords(facts, names)} to be ${done} by`
    );
  },
};

/** The words for a row's `operation` in `table`, or none for one it lacks. */
function operationWords(
  table: Readonly<Record<string, OperationWords>>,
  item: ActivityLogItem,
  names: SentenceNames
): Sentence | undefined {
  const operation = textFact(item.facts, "operation");
  return operation !== undefined && Object.hasOwn(table, operation)
    ? table[operation](item.facts, storedName(item), names)
    : undefined;
}

/**
 * The settings areas whose rows a person's named `operation` words: a job's
 * Retry or Cancel, and a change to a release. A row with no operation this
 * build knows reads as any change to its area.
 */
const OPERATION_SENTENCES: Readonly<
  Record<
    string,
    (item: ActivityLogItem, names: SentenceNames) => Sentence | undefined
  >
> = {
  "background-jobs": (item, names) =>
    operationWords(JOB_OPERATIONS, item, names),
  "content-releases": (item, names) =>
    item.what.action === "create"
      ? aboutRelease(storedName(item), "created")
      : operationWords(RELEASE_OPERATIONS, item, names),
};

/** A run's phrase, by the kind of run its row names. */
function runSentence(item: ActivityLogItem): Sentence | undefined {
  const run = textFact(item.facts, "run");
  return run !== undefined && Object.hasOwn(RUN_PHRASES, run)
    ? phrase(RUN_PHRASES[run])
    : undefined;
}

/** A person's named `operation` in an area that words one, else nothing. */
function operationSentence(
  item: ActivityLogItem,
  names: SentenceNames
): Sentence | undefined {
  return Object.hasOwn(OPERATION_SENTENCES, item.kind.id)
    ? OPERATION_SENTENCES[item.kind.id](item, names)
    : undefined;
}

/** "changed <area>", "added to <area>": any other change to a settings area. */
function areaChangeSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  if (!SETTINGS_AREAS.has(item.kind.id)) return undefined;
  const { action } = item.what;
  const verb = Object.hasOwn(SETTINGS_VERBS, action)
    ? SETTINGS_VERBS[action]
    : undefined;
  return verb === undefined ? undefined : phrase(verb, target);
}

/** A settings area's row: a run, a search, or a change to the area. */
function settingsSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined,
  names: SentenceNames
): Sentence | undefined {
  // A system run, by its kind. An operation's run is a run too, but not a
  // system one: its area words it.
  // A plugin's email to the owners is a run its area words too.
  if (
    item.what.action === "run" &&
    item.kind.id !== "operation-runs" &&
    item.kind.id !== "plugin-super-admin-emails"
  ) {
    return runSentence(item);
  }
  if (Object.hasOwn(AREA_SENTENCES, item.kind.id)) {
    return AREA_SENTENCES[item.kind.id](item);
  }
  return operationSentence(item, names) ?? areaChangeSentence(item, target);
}

/** Each change to the site's languages, by the `operation` the row names. */
const LANGUAGE_PHRASES: Readonly<Record<string, string>> = {
  add: "added a language",
  update: "changed a language",
  reorder: "reordered the languages",
  remove: "removed a language",
  setDefault: "changed the default language",
};

/** Each change to the user fields, by the row's action. */
const USER_FIELD_PHRASES: Readonly<Record<string, string>> = {
  create: "added a user field",
  update: "changed the user fields",
  delete: "removed a user field",
};

/**
 * A row of the site's own settings: the user fields and the languages by
 * what changed (`siteSettingsAreaSentence`), any other area as a change to
 * the settings.
 */
function siteSettingsSentence(item: ActivityLogItem): Sentence | undefined {
  const own = siteSettingsAreaSentence(item);
  if (own !== undefined) return own;
  const { action } = item.what;
  return Object.hasOwn(SETTINGS_VERBS, action)
    ? phrase(SETTINGS_VERBS[action], live(item.kind.label, false, undefined))
    : undefined;
}

/**
 * A row about one of the site's own settings areas that has a phrase of its
 * own, by the `area` it names: the user fields, or the languages with the
 * codes they touched. Undefined for any other.
 */
function siteSettingsAreaSentence(item: ActivityLogItem): Sentence | undefined {
  const area = textFact(item.facts, "area");
  if (area === "user-fields") {
    const words = USER_FIELD_PHRASES[item.what.action];
    return words === undefined ? undefined : phrase(words);
  }
  if (area === "languages") {
    const operation = textFact(item.facts, "operation") ?? "update";
    const words = Object.hasOwn(LANGUAGE_PHRASES, operation)
      ? LANGUAGE_PHRASES[operation]
      : "changed the languages";
    const codes = item.facts?.languages;
    const list =
      Array.isArray(codes) && codes.length > 0
        ? ` (${codes.filter(code => typeof code === "string").join(", ")})`
        : "";
    return phrase(`${words}${list}`);
  }
  return undefined;
}

/**
 * A review of a translation that wrote no text of it, by the review the row
 * names (`translation`): "dismissed a suggestion for title (ES) in “Hello”",
 * "kept title (ES) as it is in “Hello”". Never worded as a save.
 */
function translationReviewSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  const review = textFact(item.facts, "translation");
  if (review === undefined) return undefined;
  const fields = item.facts?.changedFields;
  const field =
    Array.isArray(fields) && typeof fields[0] === "string"
      ? fields[0]
      : "a field";
  const where = item.locale ? `${field} (${item.locale.toUpperCase()})` : field;
  const verb =
    review === "suggestion-dismissed"
      ? `dismissed a suggestion for ${where} in`
      : review === "kept-as-is"
        ? `kept ${where} as it is in`
        : undefined;
  return verb === undefined ? undefined : phrase(verb, target);
}

/** A content row's phrase: its event's verb and its entry or Single. */
function contentSentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  const review = translationReviewSentence(item, target);
  if (review !== undefined) return review;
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
    toolCallSentence(item) ??
    (item.record === "security"
      ? securitySentence(item, target, names)
      : item.kind.id === "agent-read"
        ? phrase("read entries in", target)
        : item.kind.id === "collection" || item.kind.id === "single"
          ? contentSentence(item, target)
          : settingsSentence(item, target, names));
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
