/**
 * A plugin's email to the site's owners (`ctx.notify.superAdmins`): the one
 * way a plugin reaches the site's super admins by email, with every guard
 * enforced here, by core, never trusted to the plugin.
 *
 * - **Declared:** only an event the plugin lists in
 *   `contributes.superAdminEmails`, checked at start.
 * - **Production only:** nothing is sent, counted or written while the site
 *   is not production, or is held (a copied database).
 * - **Owners only:** each active super admin with an address
 *   (`ownerAddresses`). The plugin names no one and learns only how many.
 * - **Rate-limited:** the event's `perDay` (1 to 3) and 5 per plugin in 24
 *   hours, counted in core's own key space, failing closed. A failed queue
 *   gives the count back. A `dedupeKey` already sent is skipped before
 *   anything is counted, and becomes the provider's idempotency key; one
 *   another call is sending is `unavailable` until that call has.
 * - **On the record:** one owners-only Activity log row per email, written as
 *   the System in the same transaction as the queued emails, naming the
 *   plugin, the event and how many owners: never the subject, the body or an
 *   address. One log line for every outcome.
 * - **Prefixed:** the subject reads `[<plugin label>] <subject>`, and a fixed
 *   footer names the package. A label claiming "Nextly" outside the
 *   `@nextlyhq/` scope falls back to the package name.
 * - **Plain text:** HTML in the body is refused; core writes the HTML part
 *   from the escaped lines. No sender, reply address, copies, template or
 *   attachment is the plugin's to set.
 * - **No links but core's own:** a URL scheme, `www.`, an address or a host
 *   name other than the site's own is refused; the one link is core's, made
 *   from an `/admin/...` path on the site's own origin.
 *
 * Never throws: every outcome is a result, and an unexpected failure is
 * `unavailable`. A turned-off event (Settings) is skipped like the rest.
 *
 * @module domains/email/plugin-super-admin-email
 * @experimental
 */
import { createHash, randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { asciiSkeleton } from "../../shared/lib/confusable-skeleton";
import type {
  AdmittedReservation,
  LimitReservation,
} from "../limits/plugin-limiter";
import {
  DEDUPE_RULE,
  SENDING_RULE,
  type SuperAdminEmailsPerDay,
} from "../limits/plugin-super-admin-email-limits";

import { escapeHtml } from "./services/template-engine";

/**
 * The activity-log namespace a plugin's emails to the owners, and the owners'
 * choices about them, are filed under, declared in
 * `audit/settings-activity-namespaces` and read by owners alone.
 *
 * @experimental
 */
export const PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION =
  "plugin-super-admin-emails" as const;

/**
 * @experimental One kind of email a plugin may send the site's owners, as it
 * declares it in `contributes.superAdminEmails` and passes it to
 * `ctx.notify.superAdmins`.
 */
export interface SuperAdminEmailDeclaration<TEvent extends string = string> {
  /** Lowercase letters, digits and hyphens, 1 to 48, unique in the plugin. */
  readonly event: TEvent;
  /** Plain words, one line: what happened. Shown to owners in Settings and the Activity log. */
  readonly label: string;
  /** Plain words, one line: why owners must know. Shown in Settings and at `nextly plugins add`. */
  readonly why: string;
  /** How many of this event may go in 24 hours: 1 to 3, 1 when left out. */
  readonly perDay?: SuperAdminEmailsPerDay;
}

/**
 * @experimental Declare one kind of email to the site's owners, typed, to
 * list in `contributes.superAdminEmails` and pass to
 * `ctx.notify.superAdmins` as its `event`.
 */
export function defineSuperAdminEmail<const TEvent extends string>(
  declaration: SuperAdminEmailDeclaration<TEvent>
): SuperAdminEmailDeclaration<TEvent> {
  return Object.freeze({ ...declaration });
}

/** @experimental What `ctx.notify.superAdmins` takes. */
export interface SuperAdminEmailInput {
  /** The declaration, as listed in `contributes.superAdminEmails`. */
  event: SuperAdminEmailDeclaration;
  /** Plain text, one line, at most 100 characters. */
  subject: string;
  /** Plain text, at most 4,000 characters and 60 lines. No HTML, no links. */
  body: string;
  /**
   * At most 128 characters: an email with a key already sent for the event
   * is skipped, and each owner's copy is sent under it once.
   */
  dedupeKey?: string;
  /** A path under `/admin/`: core links it, on the site's own origin. */
  adminPath?: string;
}

/** @experimental Why a call sent nothing, the plugin having done nothing wrong. */
export type SuperAdminEmailSkipReason =
  | "not-production"
  | "held"
  | "turned-off"
  | "email-not-configured"
  | "no-recipients"
  | "duplicate";

/** @experimental The plugin's mistake, by code only: never the text at fault. */
export type SuperAdminEmailProblem =
  | "undeclared-event"
  | "subject-empty"
  | "subject-too-long"
  | "subject-multiline"
  | "subject-has-link"
  | "subject-claims-nextly"
  | "body-empty"
  | "body-too-long"
  | "body-has-control-character"
  | "body-has-html"
  | "body-has-link"
  | "bad-admin-path"
  | "bad-dedupe-key"
  | "plugin-name-has-link"
  | "plugin-name-misleading"
  | "in-transaction";

/**
 * @experimental What `ctx.notify.superAdmins` came to. It never throws.
 *
 * `unavailable` means the emails were not sent, or not known to be: the
 * database did not answer, or another call with the same `dedupeKey` is
 * sending it and has not finished. Ask again later with the same key: a key
 * whose emails were sent is `skipped` as a `duplicate`, so none goes twice.
 */
export type SuperAdminEmailResult =
  | { status: "queued"; recipients: number }
  | { status: "skipped"; reason: SuperAdminEmailSkipReason }
  | { status: "refused"; reason: "rate-limited"; retryAfterMs: number }
  | { status: "invalid"; problem: SuperAdminEmailProblem }
  | { status: "unavailable" };

/** @experimental A plugin's `ctx.notify`. */
export interface PluginNotifyApi {
  /**
   * Email the site's owners about an event this plugin declares in
   * `contributes.superAdminEmails`. Production only, owners only, limited,
   * plain text, prefixed with the plugin's label and recorded in the Activity
   * log. Never throws: see the result. Call it outside any transaction.
   */
  superAdmins(input: SuperAdminEmailInput): Promise<SuperAdminEmailResult>;
}

/** The longest subject a plugin may give, after trimming. */
const SUPER_ADMIN_EMAIL_SUBJECT_MAX = 100;
/** The longest body, in characters. */
const SUPER_ADMIN_EMAIL_BODY_MAX = 4000;
/** The most lines a body may have. */
const SUPER_ADMIN_EMAIL_BODY_LINES_MAX = 60;
/** The longest `dedupeKey`. */
const SUPER_ADMIN_EMAIL_DEDUPE_KEY_MAX = 128;
/** The longest `adminPath`. */
const ADMIN_PATH_MAX = 200;
/** The longest label a subject is prefixed with. */
const LABEL_MAX = 40;

/**
 * Whether `code` is a control character, or a character that reorders the
 * text around it (bidirectional overrides and isolates), which can make a
 * line read as something it is not.
 */
function isMisleadingCode(code: number): boolean {
  return MISLEADING_RANGES.some(([from, to]) => code >= from && code <= to);
}

/**
 * The code points `isMisleadingCode` refuses, as inclusive ranges: the
 * control characters; the zero-width spaces and joiners and the
 * left-to-right and right-to-left marks, invisible, so a word can hide
 * inside another; the word joiner and the byte-order mark; and the
 * bidirectional overrides and isolates.
 */
const MISLEADING_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200f],
  [0x2060, 0x2060],
  [0xfeff, 0xfeff],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

/**
 * Whether `text` holds a control or reordering character, sparing the
 * characters in `allowed` (a body's line break and tab). Read by code point,
 * so a pattern of control characters never has to be written out.
 *
 * @experimental
 */
export function holdsMisleadingCharacter(
  text: string,
  allowed: ReadonlySet<string> = NONE_ALLOWED
): boolean {
  for (const character of text) {
    if (allowed.has(character)) continue;
    if (isMisleadingCode(character.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

/** No character spared. */
const NONE_ALLOWED: ReadonlySet<string> = new Set();
/** What a body may hold of the control characters: a line break and a tab. */
const BODY_ALLOWED: ReadonlySet<string> = new Set(["\n", "\t"]);

/** Something that reads as an HTML tag, a comment or a declaration. */
const HTML_TAG = /<[a-z!/?][^>]*>/i;

/** A URL scheme with its slashes, or a scheme that needs none. */
const SCHEME =
  /\b[a-z][a-z0-9+.-]*:\/\/|\b(?:mailto|tel|sms|data|javascript|vbscript|file):/i;
/** `www.`, which mail clients link with no scheme at all. */
const WWW = /\bwww\./i;
/**
 * A host name in running text: labels joined by dots, ending in a label of
 * letters or an internationalized one in its ASCII form (`xn--p1ai`), as mail
 * clients link `pay.example.com` or `someone@example.com` written plainly.
 * Starts where no letter, digit, dot or hyphen precedes it.
 */
const HOST_LIKE =
  /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]{1,59}|\p{L}{2,63})(?![\p{L}\p{N}])/giu;
/** An IPv4 address written in numbers. */
const IPV4 = /(?<![\p{N}.])(?:\d{1,3}\.){3}\d{1,3}(?![\p{N}])/u;
/**
 * An IPv6 address: eight groups, or fewer around a `::`. A time such as
 * 12:30:45 has neither, so it never reads as one.
 */
const IPV6 =
  /(?<![\p{L}\p{N}:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:)*[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:)*[0-9a-f]{0,4})(?![\p{L}\p{N}:])/iu;
/**
 * Whole file names a body may name without reading as a host. Only names, never a bare
 * ending, and none ending in `.md`: that is Moldova's top-level domain, so
 * `readme.md` is a real host, as `notes.md` is.
 */
const FILE_NAMES = new Set([
  "nextly.config.ts",
  "nextly.config.js",
  "nextly.config.mjs",
  "next.config.ts",
  "next.config.js",
  "next.config.mjs",
  "package.json",
  "tsconfig.json",
]);

/** The plugin's subject: trimmed, or the problem with it. */
function checkedSubject(
  subject: unknown,
  ownHosts: ReadonlySet<string>,
  nextlyVerified: boolean
): { subject: string } | { problem: SuperAdminEmailProblem } {
  const trimmed = typeof subject === "string" ? subject.trim() : "";
  if (trimmed === "") return { problem: "subject-empty" };
  // Any line break or control character: a subject is one header line.
  if (holdsMisleadingCharacter(trimmed))
    return { problem: "subject-multiline" };
  if (trimmed.length > SUPER_ADMIN_EMAIL_SUBJECT_MAX) {
    return { problem: "subject-too-long" };
  }
  if (hasLink(trimmed, ownHosts)) return { problem: "subject-has-link" };
  // Only a package verified as Nextly's own may speak as Nextly.
  if (!nextlyVerified && claimsNextly(trimmed)) {
    return { problem: "subject-claims-nextly" };
  }
  return { subject: trimmed };
}

/** The plugin's body, its line breaks made `\n`, or the problem with it. */
function checkedBody(
  body: unknown,
  ownHosts: ReadonlySet<string>
): { body: string } | { problem: SuperAdminEmailProblem } {
  const text =
    typeof body === "string" ? body.replace(/\r\n?/g, "\n").trim() : "";
  if (text === "") return { problem: "body-empty" };
  if (
    text.length > SUPER_ADMIN_EMAIL_BODY_MAX ||
    text.split("\n").length > SUPER_ADMIN_EMAIL_BODY_LINES_MAX
  ) {
    return { problem: "body-too-long" };
  }
  if (holdsMisleadingCharacter(text, BODY_ALLOWED)) {
    return { problem: "body-has-control-character" };
  }
  // Refused rather than escaped and sent: an `<a>` or `<img>` attempt never
  // reaches an owner, even as visible text.
  if (HTML_TAG.test(text)) return { problem: "body-has-html" };
  if (hasLink(text, ownHosts)) return { problem: "body-has-link" };
  return { body: text };
}

/**
 * Whether the host-like `token` found at `at` in `text` reads as a file name
 * rather than a host: it ends in a file ending, and nothing around it makes
 * it a host. Each file ending is a real top-level domain too, so a token after
 * an `@` (an address) or before a `/` or `:` (a path or a port) is a host
 * whatever its ending.
 */
function readsAsFileName(text: string, token: string, at: number): boolean {
  if (!FILE_NAMES.has(token.toLowerCase())) return false;
  const before = text[at - 1];
  const after = text[at + token.length];
  return before !== "@" && after !== "/" && after !== ":";
}

/**
 * Whether `text` holds anything a mail client would make a link of: a URL
 * scheme, `www.`, or a host name other than the site's own (an address's
 * included), a file name such as `nextly.config.ts` aside.
 */
export function hasLink(text: string, ownHosts: ReadonlySet<string>): boolean {
  if (SCHEME.test(text) || WWW.test(text)) return true;
  if (IPV4.test(text) || IPV6.test(text)) return true;
  for (const match of text.matchAll(HOST_LIKE)) {
    const [token] = match;
    if (readsAsFileName(text, token, match.index)) continue;
    if (!ownHosts.has(token.toLowerCase())) return true;
  }
  return false;
}

/** A path under `/admin/` with nothing that could leave the site's origin. */
function adminPathProblem(path: unknown): boolean {
  if (path === undefined) return false;
  if (typeof path !== "string") return true;
  // The path alone, before any query or fragment: those never change where
  // the link leads, so a query may carry encoded values.
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  return (
    path.length > ADMIN_PATH_MAX ||
    !/^\/admin\/[A-Za-z0-9\-._~/?=&%+#]*$/.test(path) ||
    pathname.includes("//") ||
    pathname.includes("..") ||
    // An encoded dot, slash or backslash in the path would resolve outside
    // `/admin/` once a browser reads the link, however the raw path reads.
    /%(?:2e|2f|5c)/i.test(pathname) ||
    !resolvesUnderAdmin(path)
  );
}

/** Whether `path`, resolved as a browser resolves a link, stays under `/admin/`. */
function resolvesUnderAdmin(path: string): boolean {
  const base = "https://site.invalid";
  try {
    const resolved = new URL(path, base);
    return resolved.origin === base && resolved.pathname.startsWith("/admin/");
  } catch {
    return false;
  }
}

/** A dedupe key: 1 to 128 characters, no control characters. */
function dedupeKeyProblem(key: unknown): boolean {
  if (key === undefined) return false;
  return (
    typeof key !== "string" ||
    key.length === 0 ||
    key.length > SUPER_ADMIN_EMAIL_DEDUPE_KEY_MAX ||
    holdsMisleadingCharacter(key)
  );
}

/**
 * Look-alikes of Latin letters, from the Cyrillic and Greek alphabets and a
 * few symbols, folded to the letter they pass for before the skeleton is
 * read. Kept beside Unicode's data because UTS #39 gives some of them a
 * prototype that is not an ASCII letter (Greek epsilon's is Latin open e),
 * or none, so the skeleton alone would leave them out of the word.
 */
const CONFUSABLES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    // Cyrillic
    а: "a",
    е: "e",
    ё: "e",
    о: "o",
    р: "p",
    с: "c",
    у: "y",
    х: "x",
    т: "t",
    к: "k",
    м: "m",
    н: "h",
    в: "b",
    і: "i",
    ӏ: "l",
    ј: "j",
    ѕ: "s",
    һ: "h",
    ү: "y",
    А: "a",
    Е: "e",
    О: "o",
    Р: "p",
    С: "c",
    У: "y",
    Х: "x",
    Т: "t",
    К: "k",
    М: "m",
    Н: "h",
    В: "b",
    І: "i",
    Ӏ: "l",
    Ү: "y",
    // Greek
    α: "a",
    ε: "e",
    η: "n",
    ι: "i",
    κ: "k",
    ν: "v",
    ο: "o",
    ρ: "p",
    τ: "t",
    υ: "u",
    χ: "x",
    γ: "y",
    Α: "a",
    Β: "b",
    Ε: "e",
    Η: "h",
    Ι: "i",
    Κ: "k",
    Ν: "n",
    Ο: "o",
    Ρ: "p",
    Τ: "t",
    Υ: "y",
    Χ: "x",
    Ζ: "z",
    // Symbols that pass for an l
    "1": "l",
    "|": "l",
  })
);

/**
 * `text` as the "Nextly" check reads it: full-width letters made plain and
 * the look-alikes above folded, then its UTS #39 skeleton toward ASCII
 * (`asciiSkeleton`: every look-alike
 * Unicode's confusables data names, and the Latin small capitals, read as
 * the letters they pass for), lower case, and everything but letters and
 * digits removed, so spaced or dotted letters join up and invisible
 * (default-ignorable) characters fall out with the rest.
 */
function wordsOf(text: string): string {
  const folded = Array.from(text.normalize("NFKC"))
    .map(character => CONFUSABLES.get(character) ?? character)
    .join("");
  return asciiSkeleton(folded)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Whether `text` claims to be Nextly, however it is written: with look-alike
 * letters, invisible characters, spaces or dots between the letters, or a
 * capital I for the l.
 */
function claimsNextly(text: string): boolean {
  const words = wordsOf(text);
  return (
    words.includes("nextly") || words.replace(/i/g, "l").includes("nextly")
  );
}

/** A label's text on one line, its line breaks and tabs made spaces. */
function oneLine(value: string): string {
  return value
    .replace(/[\t\n\r]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether `candidate`, a name the plugin chose (its label, its package
 * name), may stand in an email to the owners: not empty, no invisible or
 * control character, no link, and no claim to be Nextly unless the package is
 * verified as one of Nextly's own. One rule for the subject's prefix and the
 * footer, so neither can say what the other may not.
 */
function pluginNamePasses(
  candidate: string,
  ownHosts: ReadonlySet<string>,
  nextlyVerified: boolean
): boolean {
  return (
    candidate !== "" &&
    !holdsMisleadingCharacter(candidate) &&
    !hasLink(candidate, ownHosts) &&
    (nextlyVerified || !claimsNextly(candidate))
  );
}

/**
 * How the footer names the plugin that sent an email: `the plugin <package>`
 * where its package name passes the same rule as the label, else `a plugin`.
 */
function sentByWords(
  packageName: string,
  ownHosts: ReadonlySet<string>,
  nextlyVerified: boolean
): string {
  return pluginNamePasses(packageName, ownHosts, nextlyVerified)
    ? `the plugin ${packageName}`
    : "a plugin";
}

/**
 * The label a subject is prefixed with: the admin's label for the plugin,
 * else its package name, else a neutral "Plugin" with the package's slug,
 * else "Plugin"; the first that passes every check, cut to 40 characters. A
 * candidate fails when it is empty, holds an invisible or control character,
 * holds a link, or claims Nextly while the package is not verified as one of
 * Nextly's own (`nextlyVerified`).
 */
export function superAdminEmailLabel(
  displayLabel: string,
  packageName: string,
  ownHosts: ReadonlySet<string>,
  nextlyVerified = false
): string {
  const passes = (candidate: string): boolean =>
    pluginNamePasses(candidate, ownHosts, nextlyVerified);
  const slug = packageName
    .replace(/^@/, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  const label =
    [oneLine(displayLabel), oneLine(packageName), `Plugin ${slug}`].find(
      passes
    ) ?? "Plugin";
  return label.length > LABEL_MAX
    ? `${label.slice(0, LABEL_MAX - 1).trimEnd()}…`
    : label;
}

/** What core composes for the owners, every byte of it. */
interface SuperAdminEmailMessage {
  subject: string;
  plainText: string;
  html: string;
}

/** The site as the email names and links it. */
export interface SuperAdminEmailSite {
  /** The site's name, as an owners' email names it. */
  name: string;
  /** The admin's public origin, or null: then no link. */
  origin: string | null;
}

/**
 * The email: `[label] subject`, the plugin's body, core's one link where an
 * `adminPath` was given and the site has an origin, and core's fixed footer
 * naming the package. The HTML part is the same lines, each escaped.
 */
function superAdminEmailMessage(input: {
  label: string;
  /** How the footer names the sender: `the plugin <package>` or `a plugin`. */
  sentBy: string;
  subject: string;
  body: string;
  adminPath?: string;
  site: SuperAdminEmailSite;
}): SuperAdminEmailMessage {
  const link =
    input.adminPath !== undefined && input.site.origin !== null
      ? `${input.site.origin}${input.adminPath}`
      : null;
  const footer = `Sent by ${input.sentBy} on ${input.site.name}, shown in your admin as "${input.label}". You get this because you’re an owner of ${input.site.name}. Every email a plugin sends you is listed in the Activity log.`;
  const plainText = [
    input.body,
    ...(link === null ? [] : [`Open in your admin: ${link}`]),
    footer,
  ].join("\n\n");
  const html = [
    ...input.body
      .split("\n")
      .filter(line => line.trim() !== "")
      .map(line => `<p>${escapeHtml(line)}</p>`),
    ...(link === null
      ? []
      : [`<p><a href="${escapeHtml(link)}">Open in your admin</a></p>`]),
    `<p>${escapeHtml(footer)}</p>`,
  ].join("\n");
  return {
    subject: `[${input.label}] ${input.subject}`,
    plainText,
    html,
  };
}

/**
 * The Activity log entry an email is filed under: its event, and a digest of
 * the plugin, the event and the dedupe key, so the same key is found again
 * without storing it. With no key, a digest no other email shares.
 */
function superAdminEmailEntryId(
  plugin: string,
  event: string,
  dedupeKey: string | undefined
): string {
  const digest = createHash("sha256")
    .update(`${plugin}\u241f${event}\u241f${dedupeKey ?? randomUUID()}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${event}#${digest}`;
}

/** One queued email, as `queue` takes it. */
export interface SuperAdminEmailToQueue {
  to: string;
  subject: string;
  html: string;
  plainText: string;
  person: { kind: "staff"; id: string };
  idempotencyKey?: string;
}

/** The activity row a queued email writes, as `recordActivity` takes it. */
export interface SuperAdminEmailActivity {
  entityId: string;
  entityTitle: string;
  metadata: { plugin: string; event: string; recipients: number };
}

/** What sending reads and writes, so each guard is tested on its own. */
export interface PluginSuperAdminEmailDeps {
  /** Whether the calling flow has a transaction open. */
  inTransaction(): boolean;
  /** The site's environment and whether it is held, as the start decided it. */
  environment(): Promise<{ environment: string; held: boolean }>;
  /** Whether the owners turned this plugin's event off in Settings. */
  turnedOff(plugin: string, event: string): Promise<boolean>;
  /** Whether the site can send email. */
  emailConfigured(): Promise<boolean>;
  /** The owners, each with an address. */
  owners(): Promise<Array<{ id: string; email: string }>>;
  /** Whether an email was filed under `entityId` already. */
  alreadySent(entityId: string): Promise<boolean>;
  /**
   * Count one email against the event's and the plugin's allowances, and
   * hold its dedupe key while it is sent, in one update.
   */
  reserve(
    plugin: string,
    event: string,
    perDay: SuperAdminEmailsPerDay,
    dedupeKey?: string
  ): Promise<LimitReservation>;
  /** Hold a dedupe key as sent, once its emails are queued. */
  sent(plugin: string, event: string, dedupeKey: string): Promise<unknown>;
  /** Give a reservation back. */
  release(reservation: AdmittedReservation): Promise<unknown>;
  /** Whether every instance counts in one limit store, for the log. */
  storeShared(): boolean;
  /** One core transaction. */
  transaction<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>;
  /** Write the activity row in `tx`, as the System; a failure fails `tx`. */
  recordActivity(
    tx: TransactionContext,
    activity: SuperAdminEmailActivity
  ): Promise<void>;
  /**
   * Queue one email in `tx`, in core's own scope for the plugin. True when it
   * will be sent: false for one stored cancelled, as an email to an account
   * erased since the owners were read is.
   */
  queue(
    tx: TransactionContext,
    email: SuperAdminEmailToQueue
  ): Promise<boolean>;
  /**
   * The hosts that are the site's own, read from the deploy alone (no
   * database), so a call made inside a transaction is judged before anything
   * is read.
   */
  ownHosts(): ReadonlySet<string>;
  /** The site's name and origin, read on the pool. */
  site(): Promise<SuperAdminEmailSite>;
  /** What the admin calls the plugin. */
  displayLabel(plugin: string): string;
  /**
   * Whether `plugin`, the name it booted under, is a package of Nextly's own
   * that core verified as installed under that name: only then may its label
   * or subject speak as Nextly.
   */
  nextlyPackageVerified(plugin: string): boolean;
  /** Where each outcome's one line goes. */
  log: Record<"debug" | "info" | "warn" | "error", (line: object) => void>;
}

/** The plugin sending: its boot name and the events it declared, checked at start. */
export interface SuperAdminEmailSender {
  /** The name it booted under: its package name, which it cannot change. */
  name: string;
  /** Its declarations, by event, as the start checked them. */
  declared: ReadonlyMap<string, SuperAdminEmailDeclaration>;
}

/** The event a call names: the declaration's, or a string from plain JavaScript. */
function eventOf(event: unknown): string | undefined {
  if (typeof event === "string") return event;
  if (typeof event !== "object" || event === null) return undefined;
  const name: unknown = (event as { event?: unknown }).event;
  return typeof name === "string" ? name : undefined;
}

/**
 * Send `input` to the site's owners for the plugin `sender`: every guard in
 * order, preconditions first, then the count, then one transaction, so
 * nothing is counted or written for a call that was never going to send.
 *
 * @experimental
 */
export async function sendPluginSuperAdminEmail(
  deps: PluginSuperAdminEmailDeps,
  sender: SuperAdminEmailSender,
  input: SuperAdminEmailInput
): Promise<SuperAdminEmailResult> {
  // Read inside the try below: a call from plain JavaScript may hand an input
  // whose reading throws, and this never throws into its caller.
  let event: string | undefined;
  // The log line never changes the answer: a logger that throws after the
  // emails committed must not turn a sent email into `unavailable`.
  const line: OutcomeLine = (level, result) => {
    safely(
      () =>
        deps.log[level]({
          kind: "plugin-super-admin-email",
          message: `Plugin "${sender.name}" emailing the site's owners: ${result.status}`,
          plugin: sender.name,
          event: event ?? null,
          outcome: result.status,
          ...("reason" in result ? { reason: result.reason } : {}),
          ...("problem" in result ? { problem: result.problem } : {}),
          ...("recipients" in result ? { recipients: result.recipients } : {}),
          storeShared: safely(() => deps.storeShared(), false),
        }),
      undefined
    );
    return result;
  };
  try {
    event = eventOf((input as { event?: unknown } | undefined)?.event);
    return await send(deps, sender, input, event, line);
  } catch (error) {
    // Never into the caller: its name and code only, never its message,
    // which could quote an address.
    safely(
      () =>
        deps.log.error({
          kind: "plugin-super-admin-email-failed",
          message: `Plugin "${sender.name}" could not email the site's owners`,
          plugin: sender.name,
          event: event ?? null,
          error: error instanceof Error ? error.name : typeof error,
          code: (error as { code?: unknown } | null)?.code ?? null,
        }),
      undefined
    );
    return { status: "unavailable" };
  }
}

/** `read()`, or `fallback` where it throws: for the log line alone. */
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** One outcome's log line, returning the outcome. */
type OutcomeLine = (
  level: "debug" | "info" | "warn" | "error",
  result: SuperAdminEmailResult
) => SuperAdminEmailResult;

/** A call's words, checked: what is sent, once every check has passed. */
interface CheckedCall {
  event: string;
  declaration: SuperAdminEmailDeclaration;
  /** The label the subject is prefixed with, the link rule applied. */
  label: string;
  /** How the footer names the plugin, by the label's rule. */
  sentBy: string;
  subject: string;
  body: string;
  /**
   * The dedupe key and admin path as they were checked: copied before the
   * first wait, so a caller changing its input meanwhile changes nothing sent.
   */
  dedupeKey: string | undefined;
  adminPath: string | undefined;
}

/**
 * What is wrong with the name the plugin booted under, which the footer
 * names it by and which is its own choice: a link, or an invisible or
 * reordering character that could reorder the footer around it.
 */
function pluginNameProblem(
  name: string,
  ownHosts: ReadonlySet<string>
): SuperAdminEmailProblem | undefined {
  if (hasLink(name, ownHosts)) return "plugin-name-has-link";
  if (holdsMisleadingCharacter(name)) return "plugin-name-misleading";
  return undefined;
}

/**
 * Steps 1 and 2: the event is declared (the declaration the start checked,
 * never the one passed), and the plugin's words, key and path pass. Reads
 * nothing of the database.
 */
function checkedCall(
  deps: PluginSuperAdminEmailDeps,
  sender: SuperAdminEmailSender,
  input: SuperAdminEmailInput,
  event: string | undefined
): CheckedCall | { problem: SuperAdminEmailProblem } {
  const declaration =
    event === undefined ? undefined : sender.declared.get(event);
  if (event === undefined || declaration === undefined) {
    return { problem: "undeclared-event" };
  }
  const ownHosts = deps.ownHosts();
  // The footer names the plugin by the name it booted under, which is its
  // own choice: one holding a link or a misleading character is refused.
  const nameProblem = pluginNameProblem(sender.name, ownHosts);
  if (nameProblem !== undefined) return { problem: nameProblem };
  // Each read once, here, and only the copies used from now on.
  const { dedupeKey, adminPath } = input;
  // Asked once per call: whether the plugin is a verified package of Nextly's
  // own, the only kind that may speak as Nextly.
  const nextlyVerified = deps.nextlyPackageVerified(sender.name);
  const subject = checkedSubject(input.subject, ownHosts, nextlyVerified);
  if ("problem" in subject) return subject;
  const body = checkedBody(input.body, ownHosts);
  if ("problem" in body) return body;
  if (dedupeKeyProblem(dedupeKey)) return { problem: "bad-dedupe-key" };
  if (adminPathProblem(adminPath)) return { problem: "bad-admin-path" };
  return {
    event,
    declaration,
    label: superAdminEmailLabel(
      deps.displayLabel(sender.name),
      sender.name,
      ownHosts,
      nextlyVerified
    ),
    sentBy: sentByWords(sender.name, ownHosts, nextlyVerified),
    subject: subject.subject,
    body: body.body,
    dedupeKey,
    adminPath,
  };
}

/**
 * Steps 4 to 8, each a reason to send nothing, in order: production and not
 * held, not turned off, email configured, an owner to send to, and a key
 * not sent already. Nothing is counted or written by any of them. Answers
 * the owners and the entry the email is filed under, or why it is skipped.
 */
async function skipReason(
  deps: PluginSuperAdminEmailDeps,
  sender: SuperAdminEmailSender,
  call: CheckedCall,
  dedupeKey: string | undefined
): Promise<
  | { reason: SuperAdminEmailSkipReason }
  | { owners: Array<{ id: string; email: string }>; entityId: string }
> {
  const environment = await deps.environment();
  if (environment.environment !== "production") {
    return { reason: "not-production" };
  }
  if (environment.held) return { reason: "held" };
  if (await deps.turnedOff(sender.name, call.event)) {
    return { reason: "turned-off" };
  }
  if (!(await deps.emailConfigured())) {
    return { reason: "email-not-configured" };
  }
  // Read on the pool, before the transaction opens.
  const owners = await deps.owners();
  if (owners.length === 0) return { reason: "no-recipients" };
  // A key already sent costs nothing.
  const entityId = superAdminEmailEntryId(sender.name, call.event, dedupeKey);
  if (dedupeKey !== undefined && (await deps.alreadySent(entityId))) {
    return { reason: "duplicate" };
  }
  return { owners, entityId };
}

/**
 * Step 10: one transaction, the row and then every owner's email, so all of
 * it commits or none. A failure gives the count back and is rethrown.
 */
async function queueAll(
  deps: PluginSuperAdminEmailDeps,
  reservation: AdmittedReservation,
  activity: Omit<SuperAdminEmailActivity, "metadata"> & {
    metadata: Omit<SuperAdminEmailActivity["metadata"], "recipients">;
  },
  emails: SuperAdminEmailToQueue[]
): Promise<number> {
  try {
    return await deps.transaction(async tx => {
      // The emails first, then the row, so the row says how many will go:
      // still one transaction, so neither stands without the other.
      let sending = 0;
      for (const email of emails) {
        if (await deps.queue(tx, email)) sending += 1;
      }
      await deps.recordActivity(tx, {
        ...activity,
        metadata: { ...activity.metadata, recipients: sending },
      });
      return sending;
    });
  } catch (error) {
    await deps.release(reservation).catch(() => undefined);
    throw error;
  }
}

/**
 * What a reservation that was not admitted comes to, with its log level. Its
 * dedupe key already sent, it is a duplicate, not over its allowance. The key
 * held by another call, it is one only where that call has sent it by now
 * (`sentSince`): until then that call may fail, or its process have ended, so
 * the answer is unavailable, to be asked again. Any other refusal is the
 * limit; a store that did not answer is unavailable.
 */
async function notAdmitted(
  reservation: Exclude<LimitReservation, { status: "admitted" }>,
  sentSince: () => Promise<boolean>
): Promise<["debug" | "warn", SuperAdminEmailResult]> {
  if (reservation.status === "unavailable") {
    return ["warn", { status: "unavailable" }];
  }
  const held = reservation.refusedBy.includes(SENDING_RULE);
  if (
    reservation.refusedBy.includes(DEDUPE_RULE) ||
    (held && (await sentSince()))
  ) {
    return ["debug", { status: "skipped", reason: "duplicate" }];
  }
  if (held) return ["warn", { status: "unavailable" }];
  return [
    "warn",
    {
      status: "refused",
      reason: "rate-limited",
      retryAfterMs: reservation.retryAfterMs,
    },
  ];
}

/** The steps, in order, for `sendPluginSuperAdminEmail`. */
async function send(
  deps: PluginSuperAdminEmailDeps,
  sender: SuperAdminEmailSender,
  input: SuperAdminEmailInput,
  event: string | undefined,
  line: OutcomeLine
): Promise<SuperAdminEmailResult> {
  // 1-2. Declared, and the plugin's words.
  const call = checkedCall(deps, sender, input, event);
  if ("problem" in call) {
    return line("warn", { status: "invalid", problem: call.problem });
  }
  // 3. Outside any transaction: the count must never roll back with it.
  if (deps.inTransaction()) {
    return line("warn", { status: "invalid", problem: "in-transaction" });
  }
  // 4-8. Every reason to send nothing.
  const ready = await skipReason(deps, sender, call, call.dedupeKey);
  if ("reason" in ready) {
    return line("debug", { status: "skipped", reason: ready.reason });
  }
  // The site as the email names it, read before anything is counted.
  const site = await deps.site();
  // 9. The count and the hold on the dedupe key, in one update, failing closed.
  const reservation = await deps.reserve(
    sender.name,
    call.event,
    call.declaration.perDay ?? 1,
    call.dedupeKey
  );
  if (reservation.status !== "admitted") {
    return line(
      ...(await notAdmitted(reservation, () =>
        deps.alreadySent(ready.entityId)
      ))
    );
  }
  // 10. The row and the emails, in one transaction.
  const { label } = call;
  const message = superAdminEmailMessage({
    label,
    sentBy: call.sentBy,
    subject: call.subject,
    body: call.body,
    ...(call.adminPath === undefined ? {} : { adminPath: call.adminPath }),
    site,
  });
  const recipients = await queueAll(
    deps,
    reservation.reservation,
    {
      entityId: ready.entityId,
      entityTitle: `${label}: ${call.declaration.label}`,
      metadata: { plugin: sender.name, event: call.event },
    },
    ready.owners.map(owner => ({
      to: owner.email,
      subject: message.subject,
      html: message.html,
      plainText: message.plainText,
      person: { kind: "staff", id: owner.id },
      ...(call.dedupeKey === undefined
        ? {}
        : {
            idempotencyKey: `notify:${call.event}:${call.dedupeKey}:${owner.id}`,
          }),
    }))
  );
  // Best effort: the row written with the emails says they were sent too, for
  // as long as the activity log keeps it.
  if (call.dedupeKey !== undefined) {
    await deps
      .sent(sender.name, call.event, call.dedupeKey)
      .catch(() => undefined);
  }
  return line("info", { status: "queued", recipients });
}
