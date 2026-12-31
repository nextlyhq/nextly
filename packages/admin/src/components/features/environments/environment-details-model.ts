/**
 * What the environment mark's details say when the mark is opened: which copy
 * of the site this is, its environment and where that came from, the site's
 * own label, the database's stamp, whether the site is held and what waits,
 * and what the site does differently in its environment.
 *
 * Read from the held route's answer, the same one the mark is drawn from, so
 * the two never disagree. Fetched with the details' view only once the mark
 * is opened: the shell every page shares keeps the mark alone.
 *
 * @module components/features/environments/environment-details-model
 */

import { isRecord, isText } from "../dashboard/answer-guards";
import type { SearchCheck } from "../dashboard/system-health-model";

import type { EnvironmentMark } from "./environment-mark-model";
import { environmentName, markName } from "./environment-mark-words";
import { heldBannerModel } from "./held-banner-model";
import {
  isHeldEnvironment,
  isHeldSource,
  type HeldEnvironment,
  type HeldWords,
} from "./held-words";
import { sourceWords, stampTime } from "./settings/environments-settings-model";

/** The details as drawn. */
export interface EnvironmentDetails {
  /** "This is the staging copy of Harbor Café". */
  heading: string;
  /** The Environment row: the name, then where it came from. */
  environment: HeldWords;
  /** The site's own name for its environment, from the config. */
  label: string | null;
  /** The Stamp row. */
  stamp: string;
  /** The Held row: no, or yes with how many things wait. */
  held: { held: false } | { held: true; waiting: number };
  /** The Does row: what the site does differently in its environment. */
  does: string;
}

/** The site's environment facts, as the answer gives them. */
interface SiteFacts {
  source: "config" | "host" | "database-location";
  databaseOnThisMachine: boolean | null;
  runMode: "next dev" | "next start";
  stamp: { environment: HeldEnvironment; at: Date } | null;
  /** What the site does now, by the rules its senders follow (`sends`). */
  email: unknown;
  /** Email goes to the log only because no test inbox is set. */
  emailNeedsTestInbox: boolean;
  webhooks: unknown;
  emailChanged: boolean;
}

/** The answer's `site`, or null where it can't be read. */
function siteFacts(answer: Record<string, unknown>): SiteFacts | null {
  const site = answer.site;
  if (!isRecord(site) || !isHeldSource(site.source)) return null;
  // The rules in effect, as the server decided them: never the defaults,
  // which a staging site with no test inbox does not follow.
  const sends = isRecord(site.sends) ? site.sends : {};
  return {
    source: site.source,
    databaseOnThisMachine:
      typeof site.databaseOnThisMachine === "boolean"
        ? site.databaseOnThisMachine
        : null,
    runMode: site.runMode === "next start" ? "next start" : "next dev",
    stamp: stampOf(site.stamp),
    email: sends.email,
    emailNeedsTestInbox: sends.emailNeedsTestInbox === true,
    webhooks: sends.webhooks,
    emailChanged:
      Array.isArray(site.changedDefaults) &&
      site.changedDefaults.includes("email"),
  };
}

/** The stamp, or null where there is none or it can't be read. */
function stampOf(value: unknown): SiteFacts["stamp"] {
  if (!isRecord(value) || !isHeldEnvironment(value.environment)) return null;
  if (!isText(value.stampedAt)) return null;
  const at = new Date(value.stampedAt);
  return Number.isNaN(at.getTime())
    ? null
    : { environment: value.environment, at };
}

/** The heading: which copy of the site this is, by the site's own name. */
function headingOf(mark: EnvironmentMark, siteName: string | null): string {
  if (mark.environment === null) return "This site has no environment";
  if (mark.environment === "production") {
    return siteName === null
      ? "This is the live site"
      : `This is the live site, ${siteName}`;
  }
  const copy = `This is the ${environmentName(mark.environment).toLowerCase()} copy`;
  return siteName === null ? copy : `${copy} of ${siteName}`;
}

/** The Stamp row: the stamp's environment and when, or that it doesn't match. */
function stampOfRow(mark: EnvironmentMark, facts: SiteFacts): string {
  const { stamp } = facts;
  if (stamp === null) return "Not stamped yet";
  const name = environmentName(stamp.environment);
  // Held for a stamp that disagrees with the deploy: the stamp is the reason.
  if (mark.held && mark.environment !== null) return `${name} · doesn't match`;
  return `${name} · ${stampTime(stamp.at)}`;
}

/** What the site does with email, by the rule in effect. */
function emailDoes(facts: SiteFacts): string {
  if (facts.email === "catch-all") {
    return "All email, staff email included, goes to the test inbox.";
  }
  if (facts.email === "log") {
    return facts.emailNeedsTestInbox
      ? "Email is written to the log until a test inbox is set in Settings › Environments."
      : "Email is written to the log.";
  }
  return facts.emailChanged
    ? "Email is sent normally (changed in config)."
    : "Email is sent normally.";
}

/** What the site does with webhooks, by the rule in effect. */
function webhooksDo(webhooks: unknown): string {
  if (webhooks === "one-by-one") {
    return "Webhooks are off unless switched on here.";
  }
  if (webhooks === "off") return "Webhooks are off.";
  return "Webhooks are sent normally (changed in config).";
}

/** What search engines are told, by what the site's home page was found to say. */
function searchSays(search: SearchCheck | undefined): string | null {
  if (search === "noindex") return "Hidden from search engines.";
  if (search === "indexable") {
    return "Pages can be indexed: the site's Proxy isn't installed.";
  }
  // Not asked, still being asked, or the page could not be asked: nothing
  // is claimed.
  return null;
}

/** The Does row. */
function doesOf(
  mark: EnvironmentMark,
  facts: SiteFacts,
  search: SearchCheck | undefined
): string {
  if (mark.held) {
    return "Nothing is sent while the site is held: no email, webhooks, newsletters or search pings.";
  }
  if (mark.environment === "production") {
    return "Everything is sent and indexed: this is the live site.";
  }
  return [emailDoes(facts), webhooksDo(facts.webhooks), searchSays(search)]
    .filter((sentence): sentence is string => sentence !== null)
    .join(" ");
}

/**
 * The details from the answer the mark was drawn from, or null where its
 * facts can't be read.
 */
export function environmentDetails(
  answer: Record<string, unknown>,
  mark: EnvironmentMark,
  site: { name: string | null; search: SearchCheck | undefined }
): EnvironmentDetails | null {
  const facts = siteFacts(answer);
  if (facts === null) return null;
  const environment: HeldWords =
    mark.environment === null
      ? [markName(mark)]
      : [
          `${markName(mark)} · `,
          ...sourceWords({
            unknownValue: null,
            environment: mark.environment,
            source: facts.source,
            databaseOnThisMachine: facts.databaseOnThisMachine,
            runMode: facts.runMode,
          }),
        ];
  return {
    heading: headingOf(mark, site.name),
    environment,
    label: mark.label,
    stamp: stampOfRow(mark, facts),
    held: mark.held
      ? { held: true, waiting: heldBannerModel(answer)?.waitingTotal ?? 0 }
      : { held: false },
    does: doesOf(mark, facts, site.search),
  };
}

/** Whether the site's pages are asked what they tell search engines: off production, not held. */
export function asksSearch(answer: Record<string, unknown>): boolean {
  const site = answer.site;
  return (
    answer.held !== true &&
    isRecord(site) &&
    isRecord(site.defaults) &&
    isText(site.defaults.search) &&
    site.defaults.search !== "normal"
  );
}
