/**
 * Every sentence the admin says about a held site, in one place: why it is
 * held, what waits, and who may adopt it. The held banner and System health
 * read their words from here, and so does anything else that names held
 * mode, so a reason is never worded two ways.
 *
 * The server's answer reaches the browser as plain JSON, so each reason is
 * read defensively (`parseHeldReason`): one this admin can't read is no
 * reason, never a wrong one.
 *
 * The admin calls production "live": the setting says `production`, the
 * words say live.
 *
 * @module components/features/environments/held-words
 */

import { isRecord, isText } from "../dashboard/answer-guards";

/** One of the three environments, as the server names them. */
export type HeldEnvironment = "local" | "staging" | "production";

/** Where the deploy's environment came from. */
export type HeldSource = "config" | "host" | "database-location";

/** Why the site is held, as the server answers it. */
export type HeldReason =
  | {
      kind: "unknown-environment-value";
      value: string;
      allowed: HeldEnvironment[];
    }
  | {
      kind: "differs-from-stamp";
      stamped: HeldEnvironment;
      environment: HeldEnvironment;
    }
  | { kind: "another-host-project"; host: string; sameDatabase: boolean }
  | { kind: "stamp-unreadable" };

/** A piece of a sentence: words, or a setting or command shown as code. */
export type HeldWords = Array<string | { code: string }>;

const ENVIRONMENTS: readonly HeldEnvironment[] = [
  "local",
  "staging",
  "production",
];

/** Whether `value` names one of the three environments. */
export const isHeldEnvironment = (value: unknown): value is HeldEnvironment =>
  ENVIRONMENTS.some(environment => environment === value);

/** Whether `value` names where an environment came from. */
export const isHeldSource = (value: unknown): value is HeldSource =>
  value === "config" || value === "host" || value === "database-location";

/** Read a held reason from the server's answer, or null where it can't be read. */
export function parseHeldReason(value: unknown): HeldReason | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case "unknown-environment-value":
      return typeof value.value === "string" && Array.isArray(value.allowed)
        ? {
            kind: value.kind,
            value: value.value,
            allowed: value.allowed.filter(isHeldEnvironment),
          }
        : null;
    case "differs-from-stamp":
      return isHeldEnvironment(value.stamped) &&
        isHeldEnvironment(value.environment)
        ? {
            kind: value.kind,
            stamped: value.stamped,
            environment: value.environment,
          }
        : null;
    case "another-host-project":
      return isText(value.host) && typeof value.sameDatabase === "boolean"
        ? {
            kind: value.kind,
            host: value.host,
            sameDatabase: value.sameDatabase,
          }
        : null;
    case "stamp-unreadable":
      return { kind: value.kind };
    default:
      return null;
  }
}

/** An environment in a sentence: production is "live". */
function environmentWord(environment: HeldEnvironment): string {
  return environment === "production" ? "live" : environment;
}

/** A host, by its own name. */
function hostName(host: string): string {
  return host === "vercel" ? "Vercel" : host;
}

/** "a, b or c". */
function orList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** The banner's first line. */
export const HELD_TITLE = "This site is held: nothing is sent";

/**
 * Why the site is held, as the banner's second line says it, from the
 * reason and where the deploy's environment came from.
 */
export function heldSentence(
  reason: HeldReason,
  deploy: {
    environment: HeldEnvironment;
    source: HeldSource;
    /** How the site was started, where the database's place decided. */
    runMode?: "next dev" | "next start" | null;
  }
): HeldWords {
  switch (reason.kind) {
    case "unknown-environment-value":
      return [
        "The server setting ",
        { code: "NEXTLY_ENV" },
        ` is “${reason.value}”, which isn't an environment. Set it to ${orList(reason.allowed)}, then redeploy.`,
      ];
    case "differs-from-stamp": {
      const stamped = `This database was stamped ${environmentWord(reason.stamped)}.`;
      const said = environmentWord(reason.environment);
      if (deploy.source === "database-location") {
        // Live from where the database is, under `next dev`: the database is
        // not on this machine, which is what said live.
        if (
          reason.environment === "production" &&
          deploy.runMode === "next dev"
        ) {
          return [
            `${stamped} Its database is not on this machine, so the site says ${said}.`,
          ];
        }
        const command =
          reason.environment === "local" ? "next dev" : "next start";
        return [
          `${stamped} This site runs under `,
          { code: command },
          `, so it says ${said}.`,
        ];
      }
      // The host's own signal for staging is a Vercel preview deployment.
      if (deploy.source === "host" && reason.environment === "staging") {
        return [
          `${stamped} This deploy is a Vercel preview, which runs as staging.`,
        ];
      }
      return [`${stamped} This deploy says ${said}.`];
    }
    case "another-host-project": {
      const stamped = `This database was stamped live for another ${hostName(reason.host)} project.`;
      return [
        reason.sameDatabase
          ? `${stamped} This deploy is a new project, on the same database.`
          : `${stamped} This deploy is a different project.`,
      ];
    }
    case "stamp-unreadable":
      return ["This database's stamp can't be read by this version of Nextly."];
  }
}

/**
 * What waits, by kind, as the server counts it: one of core's own kinds, or
 * a held bulk send or a plugin's held side effect, named by the words its
 * declarer gave (`words`).
 */
export interface HeldWaiting {
  kind: string;
  count: number;
  words?: { one: string; other: string };
}

/** Each of core's own kinds' words, one and many. */
const KIND_WORDS: Readonly<Record<string, [string, string]>> = {
  email: ["email", "emails"],
  "webhook-delivery": ["webhook delivery", "webhook deliveries"],
};

/** A kind's words, one and many: its declarer's, else core's own; none for a kind this admin can't name. */
function kindWords(item: HeldWaiting): [string, string] | undefined {
  if (item.words !== undefined) return [item.words.one, item.words.other];
  return Object.hasOwn(KIND_WORDS, item.kind)
    ? KIND_WORDS[item.kind]
    : undefined;
}

/** The banner's waiting line: each kind with any held, or nothing yet. */
export function waitingLine(waiting: readonly HeldWaiting[]): string {
  const parts = waiting.flatMap(item => {
    const words = item.count > 0 ? kindWords(item) : undefined;
    if (words === undefined) return [];
    const [one, many] = words;
    return [`${item.count} ${item.count === 1 ? one : many}`];
  });
  return `Waiting: ${parts.length === 0 ? "nothing yet" : parts.join(" · ")}`;
}

/**
 * What the banner says on the live site's own database, where the site
 * moved to a new project and kept it: adopting keeps it live.
 */
export const MOVED_LINE =
  "The live site moved to a new project and kept its database. Adopting keeps it live and updates the stamp's project; the old one is kept as “adopted from”.";

/**
 * What the banner says of a site on another environment's own database: it
 * can't be adopted, since that would re-stamp that environment's database,
 * and what to do instead. A Vercel preview on live's (the host's own signal)
 * is named a preview, as drawn; any other, by its environment.
 */
export function sharedDatabaseLine(
  reason: Extract<HeldReason, { kind: "differs-from-stamp" }>,
  source: HeldSource
): string {
  if (reason.stamped === "production" && reason.environment === "staging") {
    return source === "host"
      ? "This staging preview runs on the live site's own database, not a copy of it, so it can't be adopted: that would re-stamp the live database. Give the preview its own database (a copy of live), then adopt that."
      : "This staging site runs on the live site's own database, not a copy of it, so it can't be adopted: that would re-stamp the live database. Give it its own database (a copy of live), then adopt that.";
  }
  const owner = environmentWord(reason.stamped);
  return `This site runs on the ${owner} site's own database, not a copy of it, so it can't be adopted: that would re-stamp the ${owner} database. Give it its own database (a copy of ${owner}), then adopt that.`;
}

/**
 * The reason, where it is an environment that differs from the stamp on that
 * environment's own database, which can't be adopted whatever set it; else
 * undefined.
 */
export function onStampedDatabase(
  reason: HeldReason,
  deploy: { sameDatabase: boolean }
): Extract<HeldReason, { kind: "differs-from-stamp" }> | undefined {
  return reason.kind === "differs-from-stamp" && deploy.sameDatabase
    ? reason
    : undefined;
}

/**
 * Who may adopt, and whom to ask, for a person who may not: "Only super
 * admins can adopt a copy as live. Ask Sara Malik."
 */
export function askLine(
  reason: HeldReason,
  environment: HeldEnvironment,
  names: readonly string[]
): string {
  const who =
    environment === "production"
      ? reason.kind === "another-host-project" && reason.sameDatabase
        ? "Only super admins can adopt this database as live."
        : "Only super admins can adopt a copy as live."
      : "Only admins and super admins can adopt this copy.";
  return names.length === 0 ? who : `${who} Ask ${orList(names)}.`;
}

/** What System health's held line says of why the site is held. */
export function heldHealthDetail(reason: HeldReason): string {
  switch (reason.kind) {
    case "unknown-environment-value":
      return `NEXTLY_ENV is “${reason.value}”, which isn't an environment.`;
    case "differs-from-stamp":
      return `This database was stamped ${environmentWord(reason.stamped)}. Email and webhooks wait.`;
    case "another-host-project":
      return "This database was stamped live. Email and webhooks wait.";
    case "stamp-unreadable":
      return "This database's stamp can't be read by this version of Nextly. Email and webhooks wait.";
  }
}
