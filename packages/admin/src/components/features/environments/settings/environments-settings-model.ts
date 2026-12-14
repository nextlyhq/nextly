/**
 * What Settings › Environments draws, read from the server's answer
 * (`GET /api/environment/settings`): this site's environment, its label, its
 * stamp, whether it is held and who may adopt it; the safety defaults in
 * effect, with those the site's config changed; the test inbox; and the held
 * bulk and scheduled sends.
 *
 * Kept apart from the components so each environment's words are tested
 * without rendering. Every value is read defensively: the answer reaches the
 * browser as plain JSON, and an answer this admin can't read draws nothing
 * rather than something wrong. The words are the approved screens' own; the
 * admin says "Live" for production, and "Environment", never "role".
 *
 * @module components/features/environments/settings/environments-settings-model
 */

import { isRecord, isText } from "../../dashboard/answer-guards";
import type { SearchCheck } from "../../dashboard/system-health-model";
import { heldBannerModel, type HeldBannerModel } from "../held-banner-model";
import {
  isHeldEnvironment,
  isHeldSource,
  type HeldEnvironment,
  type HeldSource,
  type HeldWords,
} from "../held-words";

/** The words a value or hint is said in: text, with settings shown as code. */
export type Words = HeldWords;

/** A default as the server names it. */
type EmailDefault = "log" | "catch-all" | "normal";
type WebhookDefault = "off" | "one-by-one" | "normal";
type SearchDefault = "noindex" | "noindex-no-sitemap" | "normal";

/** A stamp as the answer gives it. */
interface Stamp {
  environment: HeldEnvironment;
  stampedAt: Date;
  /** The host's project, by its host and id, or null where it named none. */
  project: { host: string; id: string } | null;
}

/** A held send, as the list shows it. */
export interface HeldSendRow {
  id: string;
  title: string;
  /** "To 2,140 people · was due 6 Dec, 09:00". */
  detail: string;
}

/** One row of the safety defaults. */
export interface DefaultRow {
  label: string;
  value: string;
  /** Changed by the site's config: a "Changed in config" mark, and the default it replaced. */
  changedFrom?: string;
  /** The value is a warning: pages can be indexed. */
  warning?: true;
}

/** The answer, read. */
export interface EnvironmentSettings {
  environment: HeldEnvironment;
  source: HeldSource;
  hostSetting: string | null;
  databaseOnThisMachine: boolean | null;
  runMode: "next dev" | "next start";
  label: string | null;
  stamp: Stamp | null;
  adoptedFrom: (Stamp & { adoptedAt: Date }) | null;
  /** The held banner's model, or null where the site is not held. */
  held: HeldBannerModel | null;
  /** `NEXTLY_ENV` as written, where it is no environment. */
  unknownValue: string | null;
  defaults: {
    email: EmailDefault;
    webhooks: WebhookDefault;
    search: SearchDefault;
  };
  changed: { email: boolean; webhooks: boolean };
  testInbox: { address: string | null } | null;
  heldSends: Array<{
    id: string;
    title: string;
    recipients: number;
    dueAt: Date | null;
  }> | null;
}

const EMAIL_DEFAULTS: readonly EmailDefault[] = ["log", "catch-all", "normal"];
const WEBHOOK_DEFAULTS: readonly WebhookDefault[] = [
  "off",
  "one-by-one",
  "normal",
];
const SEARCH_DEFAULTS: readonly SearchDefault[] = [
  "noindex",
  "noindex-no-sitemap",
  "normal",
];

/** `value` as one of `allowed`, or undefined. */
function oneOf<T extends string>(
  allowed: readonly T[],
  value: unknown
): T | undefined {
  return allowed.find(each => each === value);
}

/** A time from the answer, or undefined where it isn't one. */
function timeOf(value: unknown): Date | undefined {
  if (!isText(value)) return undefined;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? undefined : time;
}

/** A stamp from the answer, or null where there is none or it can't be read. */
function stampOf(value: unknown): Stamp | null {
  if (!isRecord(value) || !isHeldEnvironment(value.environment)) return null;
  const stampedAt = timeOf(value.stampedAt);
  if (stampedAt === undefined) return null;
  const project =
    isRecord(value.project) &&
    isText(value.project.host) &&
    isText(value.project.id)
      ? { host: value.project.host, id: value.project.id }
      : null;
  return { environment: value.environment, stampedAt, project };
}

/** The held sends from the answer, each read on its own. */
function heldSendsOf(value: unknown): EnvironmentSettings["heldSends"] {
  if (!Array.isArray(value)) return null;
  return value.flatMap(item => {
    if (
      !isRecord(item) ||
      !isText(item.id) ||
      !isText(item.title) ||
      typeof item.recipients !== "number"
    ) {
      return [];
    }
    return [
      {
        id: item.id,
        title: item.title,
        recipients: item.recipients,
        dueAt: timeOf(item.dueAt) ?? null,
      },
    ];
  });
}

/** Which defaults the config changed, from the answer's list. */
function changedOf(value: unknown): EnvironmentSettings["changed"] {
  const list = Array.isArray(value) ? value : [];
  return { email: list.includes("email"), webhooks: list.includes("webhooks") };
}

/** The defaults in effect from the answer, or undefined where one can't be read. */
function defaultsOf(
  value: unknown
): EnvironmentSettings["defaults"] | undefined {
  const defaults = isRecord(value) ? value : {};
  const email = oneOf(EMAIL_DEFAULTS, defaults.email);
  const webhooks = oneOf(WEBHOOK_DEFAULTS, defaults.webhooks);
  const search = oneOf(SEARCH_DEFAULTS, defaults.search);
  return email === undefined || webhooks === undefined || search === undefined
    ? undefined
    : { email, webhooks, search };
}

/** The stamp the site's was adopted from, where the answer gives it whole. */
function adoptedFromOf(value: unknown): EnvironmentSettings["adoptedFrom"] {
  const adopted = stampOf(value);
  const adoptedAt = isRecord(value) ? timeOf(value.adoptedAt) : undefined;
  return adopted !== null && adoptedAt !== undefined
    ? { ...adopted, adoptedAt }
    : null;
}

/** `NEXTLY_ENV` as written, where the site is held for it being no environment. */
function unknownValueOf(value: unknown): string | null {
  const held = isRecord(value) ? value : {};
  const reason = isRecord(held.reason) ? held.reason : {};
  return held.held === true &&
    reason.kind === "unknown-environment-value" &&
    typeof reason.value === "string"
    ? reason.value
    : null;
}

/** The test inbox from the answer: where the environment has one, its address or none. */
function testInboxOf(value: unknown): EnvironmentSettings["testInbox"] {
  return isRecord(value)
    ? { address: isText(value.address) ? value.address : null }
    : null;
}

/**
 * The answer, read, or null where it can't be: a page this admin can't read
 * says so rather than drawing a wrong environment.
 */
export function parseEnvironmentSettings(
  answer: unknown
): EnvironmentSettings | null {
  if (!isRecord(answer)) return null;
  const { environment, source } = answer;
  const defaults = defaultsOf(answer.defaults);
  if (
    !isHeldEnvironment(environment) ||
    !isHeldSource(source) ||
    defaults === undefined
  ) {
    return null;
  }
  return {
    environment,
    source,
    hostSetting: isText(answer.hostSetting) ? answer.hostSetting : null,
    databaseOnThisMachine:
      typeof answer.databaseOnThisMachine === "boolean"
        ? answer.databaseOnThisMachine
        : null,
    runMode: answer.runMode === "next start" ? "next start" : "next dev",
    label: isText(answer.label) ? answer.label : null,
    stamp: stampOf(answer.stamp),
    adoptedFrom: adoptedFromOf(answer.adoptedFrom),
    held: heldBannerModel(answer.held),
    unknownValue: unknownValueOf(answer.held),
    defaults,
    changed: changedOf(answer.changedDefaults),
    testInbox: testInboxOf(answer.testInbox),
    heldSends: heldSendsOf(answer.heldSends),
  };
}

/** The environment's name in the admin: production is "Live". */
export function environmentName(environment: HeldEnvironment): string {
  return environment === "production"
    ? "Live"
    : environment === "staging"
      ? "Staging"
      : "Local";
}

/** The environment's name inside a sentence: "live", "staging", "local". */
function environmentWord(environment: HeldEnvironment): string {
  return environmentName(environment).toLowerCase();
}

/** The months as the dates say them: "Sep", never "Sept", whatever the browser's locale data. */
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Two digits: "09". */
function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** "6 Dec", on the reader's own clock. */
function dayMonth(time: Date): string {
  return `${time.getDate()} ${MONTHS[time.getMonth()]}`;
}

/** "09:00", on the reader's own clock. */
function clock(time: Date): string {
  return `${twoDigits(time.getHours())}:${twoDigits(time.getMinutes())}`;
}

/** "2 Sep 2026". */
function day(time: Date): string {
  return `${dayMonth(time)} ${time.getFullYear()}`;
}

/** "14 Nov 2026, 10:02". */
function stampTime(time: Date): string {
  return `${day(time)}, ${clock(time)}`;
}

/** "6 Dec, 09:00". */
function dueTime(time: Date): string {
  return `${dayMonth(time)}, ${clock(time)}`;
}

/** A project as a sentence names it: "prj_harbor (Vercel)". */
function projectText(project: Stamp["project"]): string | null {
  if (project === null) return null;
  return `${project.id} (${project.host === "vercel" ? "Vercel" : project.host})`;
}

/**
 * Where this site's environment came from, as the Environment row's hint
 * says it.
 */
export function sourceWords(settings: EnvironmentSettings): Words {
  if (settings.unknownValue !== null) {
    return [
      { code: "NEXTLY_ENV" },
      ` is “${settings.unknownValue}”, which isn't an environment.`,
    ];
  }
  const { environment } = settings;
  switch (settings.source) {
    case "config":
      return [
        "Set by ",
        { code: `NEXTLY_ENV=${environment}` },
        " on the server",
      ];
    case "host":
      if (environment === "staging") {
        return [
          "From Vercel: a preview deployment, or the custom environment “staging”",
        ];
      }
      return [
        "From Vercel: ",
        {
          code: `VERCEL_ENV=${environment === "local" ? "development" : "production"}`,
        },
      ];
    case "database-location":
      if (settings.databaseOnThisMachine === false) {
        return ["From where the database is: not on this machine"];
      }
      return [
        "From where the database is: on this machine, running under ",
        { code: settings.runMode },
      ];
  }
}

/** The Stamp row: its value and its hint. */
export function stampRow(settings: EnvironmentSettings): {
  value: string;
  hint: string;
} {
  const { stamp } = settings;
  if (stamp === null) {
    return {
      value: "Not stamped yet",
      hint: "Written into the database on its first start; only adopting a copy changes it.",
    };
  }
  const name = environmentName(stamp.environment);
  const when = stampTime(stamp.stampedAt);
  const project = projectText(stamp.project);
  if (settings.held !== null && settings.unknownValue === null) {
    return {
      value: `${name} · ${when} · ${project === null ? "this machine" : `project ${project}`}`,
      hint: "The deploy and the stamp disagree, so the site is held.",
    };
  }
  const projectHint =
    project ?? (stamp.environment === "local" ? "none (this machine)" : "none");
  return {
    value: `${name} · ${when}`,
    hint: `Project: ${projectHint}. Written into the database on its first start; only adopting a copy changes it.`,
  };
}

/** The Adopted from row, where the stamp replaced another and the site is not held. */
export function adoptedFromRow(
  settings: EnvironmentSettings
): { value: string; hint: string } | null {
  const adopted = settings.adoptedFrom;
  if (adopted === null || settings.held !== null) return null;
  const project = projectText(adopted.project);
  return {
    value: `${environmentName(adopted.environment)} · ${day(adopted.stampedAt)}${project === null ? "" : ` · project ${project}`}`,
    hint: `Adopted on ${day(adopted.adoptedAt)}.`,
  };
}

/**
 * Who may adopt a copy here, by today's rule (the server's, `held/answer`):
 * a super admin as any environment, an admin as staging or local.
 */
export function whoMayRow(environment: HeldEnvironment): {
  value: string;
  hint: string;
} {
  return environment === "production"
    ? {
        value: "Super admins",
        hint: "Only super admins can adopt a copy as live.",
      }
    : {
        value: "Admins and super admins",
        hint: `Admins and super admins can adopt a copy as ${environmentWord(environment)}. Only super admins can adopt one as live.`,
      };
}

/** The Search engines row, by what the site's pages were found to say. */
function searchRow(
  settings: EnvironmentSettings,
  check: SearchCheck | undefined
): DefaultRow {
  if (settings.defaults.search === "normal") {
    return { label: "Search engines", value: "Indexed" };
  }
  switch (check) {
    case "indexable":
      return {
        label: "Search engines",
        value:
          "Pages can be indexed: the site's Proxy isn't installed, so pages don't send noindex.",
        warning: true,
      };
    case "noindex":
      return { label: "Search engines", value: "Asked to stay away (noindex)" };
    case "unread":
      return {
        label: "Search engines",
        value: "Asked to stay away (noindex); couldn't check the site's pages",
      };
    default:
      return { label: "Search engines", value: "Checking…" };
  }
}

/** The Email row's value, by the default in effect. */
function emailValue(email: EmailDefault): string {
  switch (email) {
    case "normal":
      return "Sent normally";
    case "catch-all":
      return "All email, staff email included, goes to the test inbox below";
    case "log":
      return "Written to the log (local site)";
  }
}

/** The Webhooks row's value, by the default in effect and the environment. */
function webhooksValue(webhooks: WebhookDefault): string {
  switch (webhooks) {
    case "normal":
      return "Sent";
    case "one-by-one":
      return "Off, except those switched on below";
    case "off":
      return "Off: not sent on local sites";
  }
}

/** What a changed default replaced, in the environment's words. */
function ownDefaultHint(
  environment: HeldEnvironment,
  kind: "email" | "webhooks"
): string {
  const whose =
    environment === "staging" ? "Staging's default" : "The local default";
  if (kind === "email") {
    return environment === "staging"
      ? `${whose}: all email, staff email included, to the test inbox.`
      : `${whose}: written to the log.`;
  }
  return environment === "staging"
    ? `${whose}: off, except those switched on one by one.`
    : `${whose}: not sent on local sites.`;
}

/**
 * The safety defaults in effect, row by row, with each the site's config
 * changed marked and the default it replaced. Off production, the Search row
 * says what the site's pages were found to tell search engines (`check`).
 */
export function defaultRows(
  settings: EnvironmentSettings,
  check: SearchCheck | undefined
): DefaultRow[] {
  const { environment, defaults, changed } = settings;
  if (environment === "production") {
    return [
      { label: "Email", value: "Sent normally" },
      { label: "Webhooks", value: "Sent" },
      { label: "Search engines", value: "Indexed" },
      { label: "Sitemap", value: "Served" },
      { label: "Newsletters and scheduled sends", value: "Sent" },
    ];
  }
  const email: DefaultRow = {
    label: "Email",
    value: emailValue(defaults.email),
    ...(changed.email
      ? { changedFrom: ownDefaultHint(environment, "email") }
      : {}),
  };
  const webhooks: DefaultRow = {
    label: "Webhooks",
    value: webhooksValue(defaults.webhooks),
    ...(changed.webhooks
      ? { changedFrom: ownDefaultHint(environment, "webhooks") }
      : {}),
  };
  return [
    email,
    webhooks,
    searchRow(settings, check),
    {
      label: "Sitemap",
      value: defaults.search === "noindex-no-sitemap" ? "Not served" : "Served",
    },
    {
      label: "Newsletters and scheduled sends",
      value: "Held below until released or discarded",
    },
  ];
}

/** The note under the safety defaults. */
export function defaultsNote(environment: HeldEnvironment): string {
  const lead =
    environment === "production"
      ? "This is the live site, so nothing is held back."
      : `What a ${environmentWord(environment)} site does so it can't reach real people or search engines.`;
  return `${lead} A default changes only in the site's config, so the change is reviewed with the code, and every change shows here and in System health.`;
}

/** What Release does with a held send, under the email rule in effect. */
export function releaseNote(settings: EnvironmentSettings): string {
  const { defaults, changed, testInbox } = settings;
  const rule =
    defaults.email === "normal"
      ? changed.email
        ? "normally (changed in config)."
        : "normally."
      : defaults.email === "catch-all" && testInbox?.address
        ? "to the test inbox."
        : "written to the log.";
  return `Release sends it under this site's email rule: ${rule}${settings.held !== null ? " Nothing can be released while the site is held." : ""}`;
}

/** Each held send as the list shows it, `now` deciding "due" from "was due". */
export function heldSendRows(
  settings: EnvironmentSettings,
  now: Date
): HeldSendRow[] {
  return (settings.heldSends ?? []).map(send => {
    const people = `To ${send.recipients.toLocaleString("en-GB")} ${send.recipients === 1 ? "person" : "people"}`;
    const due =
      send.dueAt === null
        ? ""
        : ` · ${send.dueAt.getTime() <= now.getTime() ? "was due" : "due"} ${dueTime(send.dueAt)}`;
    return { id: send.id, title: send.title, detail: `${people}${due}` };
  });
}

/** The test inbox's note, saying where its config changed the email default. */
export function testInboxNote(settings: EnvironmentSettings): string {
  return `Every email this site sends goes here, staff email included: password resets and invitations too. Each names who it was meant for. With no address, email is written to the log.${settings.changed.email ? " Not used now: this site's config sends email normally." : ""}`;
}
