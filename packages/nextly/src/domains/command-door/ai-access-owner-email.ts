/**
 * The email every owner gets when the site's AI access setting changes.
 *
 * Owners are the site's active super-admins, the person who made the change
 * among them. Each gets one email per change, queued in the change's own
 * transaction, so it exists exactly when the change committed, and sent
 * once that transaction has (retried through the job queue as every queued
 * email is). It says who changed it, by name and address, from what to
 * what, when (in UTC and in the site's time zone), on which site, where in
 * the admin to set it back, named in words, and a link to the Activity log.
 *
 * Its words are core's own and fixed, never a template an admin can edit:
 * a security notice that anyone holding the email templates could reword or
 * empty would stop being one. It never carries the changer's network
 * address.
 *
 * @module domains/command-door/ai-access-owner-email
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { AI_ACCESS_LEVEL_LABELS, type AIAccessLevel } from "../ai/ai-contract";
import type { EmailService } from "../email/services/email-service";
import { escapeHtml } from "../email/services/template-engine";
import { ownerAddresses } from "../email/staff-addresses";

/** The Activity log in the admin, as a path. */
const ACTIVITY_LOG_ADMIN_PATH = "/admin/settings/activity-log";

/** The site, as the email names it and links to it. */
export interface OwnerEmailSite {
  /** The site's name, as Settings holds it, or null while unset. */
  name: string | null;
  /** The admin's public origin, or null where none is set: then no links. */
  origin: string | null;
  /** The site's IANA time zone, as Settings holds it, or null while unset. */
  timezone: string | null;
}

/** Who made the change, as the email names them. */
export interface OwnerEmailChanger {
  name: string | null;
  email: string | null;
}

/** One change of the level, as the email reports it. */
export interface OwnerEmailChange {
  from: AIAccessLevel;
  to: AIAccessLevel;
  at: Date;
}

/** One change of any AI setting, in the words the email says it with. */
interface WordedChange {
  /** The setting, starting a sentence: "AI access". */
  setting: string;
  from: string;
  to: string;
  /** `to` as the subject says it, where the email's own words run long. */
  toInSubject?: string;
  at: Date;
  /** What an owner who did not expect it does to put it back. */
  undo: string;
}

/** The email, in both forms. */
export interface OwnerEmailMessage {
  subject: string;
  html: string;
  plainText: string;
}

/**
 * An instant in `timeZone`, as the email writes it: "13 Dec 2026, 18:31".
 * Null for a zone this runtime does not know, so a bad setting costs the
 * line and never the email.
 */
function writtenIn(at: Date, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(at);
  } catch {
    return null;
  }
}

/**
 * When the change was made: in UTC, and in the site's own time zone where
 * Settings names one other than UTC.
 */
function whenLine(at: Date, timezone: string | null): string {
  const utc = `${writtenIn(at, "UTC") ?? at.toISOString()} UTC`;
  const zone = timezone?.trim();
  if (!zone || zone === "UTC") return `When: ${utc}`;
  const local = writtenIn(at, zone);
  return local === null ? `When: ${utc}` : `When: ${utc} (${local}, ${zone})`;
}

/**
 * A value a person typed, as one line: every run of whitespace, line breaks
 * included, becomes one space, so a name can never start a line of its own
 * and pass for one of the email's own (a "From:" or "To:").
 */
function oneLine(value: string | null): string | undefined {
  return value?.replace(/\s+/g, " ").trim();
}

/** Who made the change: their name and address, or whichever is known. */
function whoLine(changer: OwnerEmailChanger): string {
  const name = oneLine(changer.name);
  const email = oneLine(changer.email);
  if (name && email) return `Changed by: ${name} (${email})`;
  return `Changed by: ${name || email || "an account that no longer exists"}`;
}

/**
 * The site as an owners' email names it: its name, else its host, else none.
 * Shared by every email core sends the owners, a plugin's included.
 *
 * @experimental
 */
export function ownerEmailSiteName(
  site: Pick<OwnerEmailSite, "name" | "origin">
): string {
  const named = site.name?.trim();
  if (named) return named;
  if (site.origin !== null) {
    try {
      return new URL(site.origin).host;
    } catch {
      // An origin that is not a URL names nothing.
    }
  }
  return "your Nextly site";
}

/**
 * The email's words for one change: who, from what to what, when and where,
 * with the setting's place in the admin named in words, and a link to the
 * Activity log where the site has a public origin. The setting's page has no
 * link: a security notice never links to a page a site may not have. Every value is escaped in the HTML, and the subject is
 * one line whatever the site's name holds.
 *
 * @experimental
 */
export function aiAccessChangedMessage(
  change: OwnerEmailChange,
  changer: OwnerEmailChanger,
  site: OwnerEmailSite
): OwnerEmailMessage {
  return settingChangedMessage(
    {
      setting: "AI access",
      from: AI_ACCESS_LEVEL_LABELS[change.from],
      to: AI_ACCESS_LEVEL_LABELS[change.to],
      at: change.at,
      undo: "set it back in Settings › AI › Access in your admin",
    },
    changer,
    site
  );
}

/**
 * The same email for a change of who may connect AI apps, `from` and `to` in
 * words, roles by name. A choice may name a hundred roles, so the subject says
 * the choice alone (`toInSubject`): "Chosen roles".
 *
 * @experimental
 */
export function aiAppConnectorsChangedMessage(
  change: Pick<WordedChange, "from" | "to" | "at"> & { toInSubject: string },
  changer: OwnerEmailChanger,
  site: OwnerEmailSite
): OwnerEmailMessage {
  return settingChangedMessage(
    {
      ...change,
      from: oneLine(change.from) ?? "",
      to: oneLine(change.to) ?? "",
      setting: "Who may connect AI apps",
      undo: "have someone who manages AI access set it back",
    },
    changer,
    site
  );
}

/** The email's words for one change of any AI setting. */
function settingChangedMessage(
  change: WordedChange,
  changer: OwnerEmailChanger,
  site: OwnerEmailSite
): OwnerEmailMessage {
  const { setting, from, to, toInSubject = to } = change;
  const named = ownerEmailSiteName(site);
  const heading = `${setting} on ${named} changed from ${from} to ${to}`;
  const paragraphs = [
    whoLine(changer),
    `From: ${from}`,
    `To: ${to}`,
    whenLine(change.at, site.timezone),
    `Site: ${named}`,
    `If you didn’t expect this change, ${change.undo}, and check the Activity log for what happened.`,
  ];
  const links =
    site.origin === null
      ? []
      : [
          {
            label: "Open the Activity log",
            url: `${site.origin}${ACTIVITY_LOG_ADMIN_PATH}`,
          },
        ];
  const footer = `You get this because you’re an owner of ${named}. Every owner gets an email for every change of AI access.`;
  const html = [
    `<h1>${escapeHtml(heading)}</h1>`,
    ...paragraphs.map(text => `<p>${escapeHtml(text)}</p>`),
    ...links.map(
      link =>
        `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`
    ),
    `<p>${escapeHtml(footer)}</p>`,
  ].join("\n");
  const plainText = [
    heading,
    ...paragraphs,
    ...links.map(link => `${link.label}: ${link.url}`),
    footer,
  ].join("\n\n");
  // One line: a site name carrying a line break must not become a header.
  const subject = `${setting} changed to ${toInSubject} on ${named}`
    .replace(/\s+/g, " ")
    .trim();
  return { subject, html, plainText };
}

/**
 * Everything the owners' email needs that is read from the database: who
 * the owners are, with an address each, and the changer's name and address.
 * Read before the change's transaction opens, on the pool, so the
 * transaction holds its lock for the change alone.
 *
 * @experimental
 */
export interface OwnerEmailAudience {
  owners: Array<{ id: string; email: string }>;
  changer: OwnerEmailChanger;
}

/**
 * The owners (every active super-admin, with an address) and the changer,
 * `userId`, by name and address.
 *
 * @experimental
 */
export async function ownerEmailAudience(
  adapter: DrizzleAdapter,
  userId: string
): Promise<OwnerEmailAudience> {
  // The site's owners as every owners' email reads them.
  const owners = await ownerAddresses(adapter);
  const [row] = await adapter.select<{ name: unknown; email: unknown }>(
    "users",
    {
      columns: ["name", "email"],
      where: { and: [{ column: "id", op: "=", value: userId }] },
    }
  );
  return {
    owners,
    changer: {
      name: typeof row?.name === "string" ? row.name : null,
      email: typeof row?.email === "string" ? row.email : null,
    },
  };
}

/**
 * Queue one email per owner about a change of the level, in `tx`, the change's own
 * transaction. Each is sent under a key made from the change and the owner,
 * so however often its attempt runs, the provider is asked once per owner.
 *
 * @experimental
 */
export async function queueOwnerEmails(
  email: EmailService,
  tx: TransactionContext,
  input: {
    change: OwnerEmailChange & { changeId: string };
    audience: OwnerEmailAudience;
    site: OwnerEmailSite;
  }
): Promise<void> {
  await queueOwnersMessage(email, tx, {
    message: aiAccessChangedMessage(
      input.change,
      input.audience.changer,
      input.site
    ),
    owners: input.audience.owners,
    changeId: input.change.changeId,
  });
}

/** Queue `message` to every owner, in the change's transaction. */
export async function queueOwnersMessage(
  email: EmailService,
  tx: TransactionContext,
  input: {
    message: OwnerEmailMessage;
    owners: OwnerEmailAudience["owners"];
    changeId: string;
  }
): Promise<void> {
  const { message, changeId } = input;
  for (const owner of input.owners) {
    await email.queueInCoreTransaction(tx, {
      to: owner.email,
      subject: message.subject,
      html: message.html,
      plainText: message.plainText,
      person: { kind: "staff", id: owner.id },
      idempotencyKey: `ai-access:${changeId}:${owner.id}`,
    });
  }
}
