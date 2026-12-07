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

import type { ActivityLogItem } from "./activity-log-types";

/** Where a row's target leads, before the screen turns it into an address. */
export type TargetRef =
  | { kind: "entry"; slug: string; id: string }
  | { kind: "single"; slug: string }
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

/**
 * The thing a row is about, as the sentence names it. A deleted entry, and a
 * content row whose entry the read left out, reads "an entry in <collection>"
 * and is never linked: the read keeps no title for a document that is gone.
 */
export function sentenceTarget(
  item: ActivityLogItem,
  names: SentenceNames
): SentenceTarget | undefined {
  const target = item.target;
  if (!target) return undefined;
  const collection = target.slug ? names.collection(target.slug) : undefined;
  switch (target.kind) {
    case "entry": {
      const gone = target.exists === false;
      const label = gone ? null : (target.label ?? null);
      if (label === null || label === "") {
        return {
          text: `an entry in ${collection ?? "a collection"}`,
          quoted: false,
          gone,
          ...(!gone && target.slug && target.id
            ? { ref: { kind: "entry", slug: target.slug, id: target.id } }
            : {}),
        };
      }
      return {
        text: label,
        quoted: true,
        gone,
        ...(target.slug && target.id
          ? { ref: { kind: "entry", slug: target.slug, id: target.id } }
          : {}),
      };
    }
    case "single":
      return {
        text: target.label || collection || "a Single",
        quoted: false,
        gone: target.exists === false,
        ...(target.slug && target.exists !== false
          ? { ref: { kind: "single", slug: target.slug } }
          : {}),
      };
    case "collection":
      return item.kind.id === "agent-read" && target.slug
        ? {
            text: collection ?? target.slug,
            quoted: false,
            gone: false,
            ref: { kind: "collection", slug: target.slug },
          }
        : {
            // A content row naming only its collection: its entry was left
            // out by the read, deleted since or closed to the reader.
            text: `an entry in ${collection ?? "a collection"}`,
            quoted: false,
            gone: true,
          };
    case "settings":
      return { text: item.kind.label, quoted: false, gone: false };
    case "user":
      return target.exists === false || !target.label
        ? { text: "a deleted user", quoted: false, gone: true }
        : {
            text: target.label,
            quoted: false,
            gone: false,
            ...(target.id ? { ref: { kind: "user", id: target.id } } : {}),
          };
    case "key":
      return target.exists === false || !target.label
        ? {
            text: target.label ?? "a deleted API key",
            quoted: false,
            gone: true,
          }
        : {
            text: target.label,
            quoted: false,
            gone: false,
            ...(target.id ? { ref: { kind: "key", id: target.id } } : {}),
          };
  }
}

/** A security row's phrase, by its kind; undefined for a kind with none. */
function securitySentence(
  item: ActivityLogItem,
  target: SentenceTarget | undefined
): Sentence | undefined {
  const isUser = item.target?.kind === "user";
  const facts = item.facts;
  switch (item.kind.id) {
    case "login-succeeded":
      return phrase("signed in");
    case "login-failed":
      return isUser && target
        ? phrase("tried to sign in to", target, "’s account")
        : phrase("tried to sign in");
    case "password-changed":
      return isUser && target
        ? phrase("changed the password of", target)
        : phrase("changed a password");
    case "csrf-failed":
      return phrase("had a request blocked as cross-site");
    case "preview-link-minted":
      return phrase("made a preview link");
    case "preview-link-revoked":
      return phrase("revoked a preview link");
    case "preview-links-revoked":
      return phrase("revoked preview links");
    case "role-assigned": {
      const role = textFact(facts, "role");
      return isUser && target
        ? phrase("gave", target, role ? ` the role ${role}` : " a role")
        : phrase(role ? `gave the role ${role}` : "gave a role");
    }
    case "role-revoked": {
      const role = textFact(facts, "role");
      const what = role ? `took the role ${role} from` : "took a role from";
      return isUser && target
        ? phrase(what, target)
        : phrase(role ? `took away the role ${role}` : "took away a role");
    }
    case "api-key-created":
      return phrase("made the API key", target);
    case "api-key-updated":
      return phrase("changed the API key", target);
    case "api-key-revoked":
      return phrase("revoked the API key", target);
    case "collection-super-admin-access-changed":
      return phrase("changed owners’ access to", target);
    case "file.downloaded":
      return phrase("downloaded a private file from", target);
    case "user-deleted":
      return phrase("deleted a user");
    case "audit-retention-changed":
      return phrase("noticed a new retention window");
    default:
      return undefined;
  }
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
      ? securitySentence(item, target)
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
