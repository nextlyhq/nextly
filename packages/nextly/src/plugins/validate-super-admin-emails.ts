/**
 * Plugins' emails to the site's owners: the startup check on what each plugin
 * declares in `contributes.superAdminEmails`, and the declarations that
 * passed it, which are the only ones `ctx.notify` and Settings read.
 *
 * Each refusal stops the start and names the plugin and the place in its
 * list: a value that is not a list, an entry that is not a declaration, an
 * event of the wrong shape or declared twice, a label or reason that is
 * missing or more than one line, a `perDay` outside 1 to 3, and more than
 * {@link SUPER_ADMIN_EMAILS_MAX} events.
 *
 * @module plugins/validate-super-admin-emails
 */
import {
  holdsMisleadingCharacter,
  type SuperAdminEmailDeclaration,
} from "../domains/email/plugin-super-admin-email";
import {
  SUPER_ADMIN_EMAILS_PER_EVENT_MAX,
  type SuperAdminEmailsPerDay,
} from "../domains/limits/plugin-super-admin-email-limits";

import { bootNameOf } from "./plugin-consent";
import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";

/** The most events one plugin may declare. */
export const SUPER_ADMIN_EMAILS_MAX = 5;

/** An event's name: lowercase letters, digits and hyphens, 1 to 48. */
const EVENT = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/** The longest label or reason, in characters. */
const WORDS_MAX = 200;

/** Every enabled plugin's checked declarations, by its boot name. */
export type SuperAdminEmailDeclarations = ReadonlyMap<
  string,
  ReadonlyMap<string, SuperAdminEmailDeclaration>
>;

/** Plain words on one line, or undefined. */
function oneLineWords(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > WORDS_MAX) return undefined;
  return holdsMisleadingCharacter(trimmed) ? undefined : trimmed;
}

/** Whether `perDay` is left out or a whole number from 1 to the most. */
function perDayAllowed(perDay: unknown): boolean {
  return (
    perDay === undefined ||
    (typeof perDay === "number" &&
      Number.isInteger(perDay) &&
      perDay >= 1 &&
      perDay <= SUPER_ADMIN_EMAILS_PER_EVENT_MAX)
  );
}

/** Why an entry is refused: the reason's code and the words that finish the sentence. */
type Refusal = [reason: string, detail: string];

/** An entry's event, or why it is refused: its place, its shape, a repeat. */
function eventOf(
  entry: unknown,
  at: number,
  kept: ReadonlyMap<string, SuperAdminEmailDeclaration>
): string | Refusal {
  if (at >= SUPER_ADMIN_EMAILS_MAX) {
    return [
      "plugin-super-admin-emails-too-many",
      `is one more than the ${SUPER_ADMIN_EMAILS_MAX} a plugin may declare`,
    ];
  }
  if (typeof entry !== "object" || entry === null) {
    return ["plugin-super-admin-email-invalid", "is not a declaration"];
  }
  const { event } = entry as { event?: unknown };
  if (typeof event !== "string" || !EVENT.test(event)) {
    return [
      "plugin-super-admin-email-event-invalid",
      "needs an event of lowercase letters, digits and hyphens, 1 to 48 characters",
    ];
  }
  if (kept.has(event)) {
    return [
      "plugin-super-admin-email-duplicate",
      `declares the event "${event}" a second time`,
    ];
  }
  return event;
}

/** An entry's label and reason, its allowance, or why they are refused. */
function termsOf(
  entry: Record<string, unknown>
): { label: string; why: string; perDay: SuperAdminEmailsPerDay } | Refusal {
  const label = oneLineWords(entry.label);
  const why = oneLineWords(entry.why);
  if (label === undefined || why === undefined) {
    return [
      "plugin-super-admin-email-words-invalid",
      `needs a ${label === undefined ? "label" : "why"}: plain words on one line, at most ${WORDS_MAX} characters`,
    ];
  }
  if (!perDayAllowed(entry.perDay)) {
    return [
      "plugin-super-admin-email-per-day-invalid",
      `gives perDay outside 1 to ${SUPER_ADMIN_EMAILS_PER_EVENT_MAX}`,
    ];
  }
  return {
    label,
    why,
    perDay: (entry.perDay ?? 1) as SuperAdminEmailsPerDay,
  };
}

/**
 * The entry at `at` in `plugin`'s list, checked against the events already
 * kept, as a frozen copy; a fault throws, naming the plugin and the place.
 */
function checkedEntry(
  plugin: string,
  entry: unknown,
  at: number,
  kept: ReadonlyMap<string, SuperAdminEmailDeclaration>
): SuperAdminEmailDeclaration {
  const refuse = ([reason, detail]: Refusal) =>
    resolutionError(
      reason,
      `Plugin "${plugin}" declares contributes.superAdminEmails[${at}], which ${detail}.`,
      { plugin, index: at }
    );
  const event = eventOf(entry, at, kept);
  if (Array.isArray(event)) throw refuse(event);
  const terms = termsOf(entry as Record<string, unknown>);
  if (Array.isArray(terms)) throw refuse(terms);
  return Object.freeze({ event, ...terms });
}

/** One plugin's list, checked, as frozen copies by event. */
function checkedDeclarations(
  plugin: PluginDefinition
): Map<string, SuperAdminEmailDeclaration> {
  const declared: unknown = plugin.contributes?.superAdminEmails;
  const checked = new Map<string, SuperAdminEmailDeclaration>();
  if (declared === undefined) return checked;
  if (!Array.isArray(declared)) {
    throw resolutionError(
      "plugin-super-admin-emails-invalid",
      `Plugin "${plugin.name}" declares contributes.superAdminEmails as something other than a list.`,
      { plugin: plugin.name }
    );
  }
  declared.forEach((entry: unknown, at) => {
    const kept = checkedEntry(plugin.name, entry, at, checked);
    checked.set(kept.event, kept);
  });
  return checked;
}

/**
 * Every enabled plugin's declarations, checked, by the name each booted
 * under; the first that fails refuses the start. A plugin turned off is
 * skipped, as the other contribution checks skip it.
 */
export function collectSuperAdminEmails(
  plugins: readonly PluginDefinition[]
): SuperAdminEmailDeclarations {
  const collected = new Map<
    string,
    ReadonlyMap<string, SuperAdminEmailDeclaration>
  >();
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    const checked = checkedDeclarations(plugin);
    if (checked.size > 0) collected.set(bootNameOf(plugin), checked);
  }
  return collected;
}

/**
 * What the last start published, and the declarations a running dev reload
 * has read, held until it commits.
 */
interface SuperAdminEmailsStore {
  published: SuperAdminEmailDeclarations;
  stage: { next?: SuperAdminEmailDeclarations } | null;
}

// On `globalThis`, like the other boot-time registries: Next.js can evaluate
// this module in more than one server module graph, and the start that
// publishes may run in a different one from the request that reads, which
// would otherwise find no declarations at all.
const globalForSuperAdminEmails = globalThis as unknown as {
  __nextly_superAdminEmails?: SuperAdminEmailsStore;
};

function store(): SuperAdminEmailsStore {
  globalForSuperAdminEmails.__nextly_superAdminEmails ??= {
    published: new Map(),
    stage: null,
  };
  return globalForSuperAdminEmails.__nextly_superAdminEmails;
}

/**
 * Keep the declarations a start checked: the only ones a plugin's
 * `ctx.notify` sends by and Settings lists, so a list a plugin changes after
 * its start changes nothing.
 */
export function publishSuperAdminEmails(
  declarations: SuperAdminEmailDeclarations
): void {
  const held = store();
  // Held while a dev reload runs (`stageSuperAdminEmails`): installed only
  // when it commits, so a reload that is refused leaves them as they were.
  if (held.stage !== null) {
    held.stage.next = declarations;
    return;
  }
  held.published = declarations;
}

/**
 * Hold publication for the length of a dev reload, as the plugins' Inbox
 * kinds are held: `commit` installs what the reload published, `abandon`
 * keeps what ran before. Each settles once; whichever comes second does
 * nothing.
 */
export function stageSuperAdminEmails(): {
  commit: () => void;
  abandon: () => void;
} {
  const held: { next?: SuperAdminEmailDeclarations } = {};
  store().stage = held;
  let open = true;
  // Ends the hold; says whether this call was the one that ended it.
  const close = (): boolean => {
    const first = open;
    open = false;
    if (store().stage === held) store().stage = null;
    return first;
  };
  return {
    commit: () => {
      if (close() && held.next !== undefined) store().published = held.next;
    },
    abandon: () => {
      close();
    },
  };
}

/** The checked declarations of every enabled plugin, by boot name. */
export function publishedSuperAdminEmails(): SuperAdminEmailDeclarations {
  return store().published;
}
