/**
 * What Settings › Environments shows: how the running site behaves, read
 * from the one environment service and nothing beside it.
 *
 * - the environment and where it came from (`NEXTLY_ENV`, the host, or where
 *   the database is), and the site's own label for it;
 * - the database's stamp (environment, when, the host's project), and the
 *   stamp it was adopted from;
 * - whether the site is held, why and what waits: the held banner's own
 *   answer (`held/answer`), so the two never disagree;
 * - the safety defaults in effect, and which the site's config changed;
 * - the test inbox (the catch-all address), where the environment's own email
 *   default sends to it;
 * - the held bulk and scheduled sends, wherever the site holds them or any
 *   wait.
 *
 * Read by whoever may read settings. The webhooks' "Send from this staging
 * site" switches are not here: the page reads them through the webhooks' own
 * route, under its own permission.
 *
 * @module domains/environments/settings/read-model
 * @experimental
 */

import { databasePlace } from "../../../shared/lib/database-place";
import {
  webhookRuleOf,
  type WebhookRule,
} from "../../webhooks/delivery-policy";
import { heldSendWords, type HeldWords } from "../bulk-sends/registry";
import { listHeldSends, type HeldSendMeta } from "../bulk-sends/store";
import { emailRuleOf, type EmailRule } from "../catch-all/email-rule";
import { readCatchAllAddress } from "../catch-all/store";
import {
  changedSafetyDefaults,
  safetyDefaultsFor,
  type ChangeableDefault,
  type SafetyDefaults,
} from "../defaults";
import { ruleInputsOfThisProcess } from "../deploy";
import type { EnvironmentSource, SiteEnvironment } from "../environments";
import type { HeldAnswer } from "../held/answer";
import type { HostProject } from "../host-signals";
import type { SiteEnvironmentState } from "../service";
import type { SiteStamp } from "../stamp/shape";

/** A stamp as the page shows it. @experimental */
export interface StampView {
  environment: SiteEnvironment;
  /** When it was written, as an ISO 8601 time. */
  stampedAt: string;
  /** The host's project it was written for, or null where the host named none. */
  project: HostProject | null;
}

/** A held send as the page lists it. @experimental */
export interface HeldSendView {
  id: string;
  title: string;
  recipients: number;
  /** When it was due, as an ISO 8601 time; null for one sent at once. */
  dueAt: string | null;
  /** What one of its kind is called, by its declarer. */
  words: HeldWords;
}

/**
 * The running site's environment as every signed-in person may see it: what
 * the environment mark's details say on every page, and the first lines of
 * Settings › Environments. Names no project, database or address: the stamp
 * is its environment and when it was written.
 *
 * @experimental
 */
export interface SiteEnvironmentFacts {
  environment: SiteEnvironment;
  source: EnvironmentSource;
  /** The host's setting that decided it (`VERCEL_ENV=preview`), where the host did. */
  hostSetting: string | null;
  /**
   * Whether the database is on this machine, where its place decided the
   * environment; null where something else did.
   */
  databaseOnThisMachine: boolean | null;
  /** How the site was started. */
  runMode: "next dev" | "next start";
  /** The site's own name for its environment (`admin.environment.label`). */
  label: string | null;
  /** The database's stamp, without its project, or null where it has none yet. */
  stamp: Pick<StampView, "environment" | "stampedAt"> | null;
  /** The safety defaults in effect, the config's changes merged. */
  defaults: SafetyDefaults;
  /** The defaults the site's config changed. */
  changedDefaults: ChangeableDefault[];
  /**
   * What the site does now, by the rules its senders follow (`emailRuleOf`,
   * `webhookRuleOf`), not by the defaults alone: a staging site with no test
   * inbox writes its email to the log.
   */
  sends: SiteSends;
}

/** What the site does with email and webhooks now. @experimental */
export interface SiteSends {
  email: EmailRule["route"];
  /** Email goes to the log only because no test inbox is set. */
  emailNeedsTestInbox: boolean;
  webhooks: WebhookRule["route"];
}

/** What Settings › Environments shows: the site's facts, and what only settings readers see. @experimental */
export interface EnvironmentSettingsView
  extends Omit<SiteEnvironmentFacts, "stamp"> {
  /** The database's stamp, with the host's project it was written for. */
  stamp: StampView | null;
  /** The stamp this one replaced when a copy was adopted, and when. */
  adoptedFrom: (StampView & { adoptedAt: string }) | null;
  /** Whether the site is held, why and what waits: the held banner's answer. */
  held: HeldAnswer;
  /**
   * The test inbox, where the environment's own email default sends all
   * email to it (staging): the address, or null for none set. Null where the
   * environment has no test inbox.
   */
  testInbox: { address: string | null } | null;
  /**
   * The held bulk and scheduled sends, oldest first: listed where the site
   * holds them (not production, or held) or where any wait. Null otherwise.
   */
  heldSends: HeldSendView[] | null;
}

/** What the read model reads. */
export interface EnvironmentSettingsDeps {
  state: SiteEnvironmentState;
  /** The held banner's answer for the same reader. */
  held: HeldAnswer;
  /** Whether the site sends a declared bulk send now: production, not held. */
  sendsNow: boolean;
  meta: HeldSendMeta & Parameters<typeof readCatchAllAddress>[0];
  label: string | null;
  productionStart: boolean;
}

/** A stamp's fields as the page shows them. */
function stampView(
  stamp: Pick<SiteStamp, "environment" | "stampedAt" | "hostProject">
): StampView {
  return {
    environment: stamp.environment,
    stampedAt: stamp.stampedAt,
    project: stamp.hostProject,
  };
}

/** Where the database is, where its place decided the environment. */
function databaseOnThisMachine(source: EnvironmentSource): boolean | null {
  if (source !== "database-location") return null;
  // The rule's own reading of the database's place, from the same inputs the
  // environment service decided from.
  return databasePlace(ruleInputsOfThisProcess().database) !== "live";
}

/**
 * The running site's environment facts, from the environment service's one
 * answer: read from memory, so a route every page asks may answer them.
 *
 * @experimental
 */
export function siteEnvironmentFacts(
  state: SiteEnvironmentState,
  site: {
    label: string | null;
    productionStart: boolean;
    /** The email rule in effect (`emailRuleOf`), the test inbox read. */
    emailRule: EmailRule;
  }
): SiteEnvironmentFacts {
  return {
    environment: state.environment,
    source: state.source,
    hostSetting: state.source === "host" ? state.because : null,
    databaseOnThisMachine: databaseOnThisMachine(state.source),
    runMode: site.productionStart ? "next start" : "next dev",
    label: site.label,
    stamp:
      state.stamp === null
        ? null
        : {
            environment: state.stamp.environment,
            stampedAt: state.stamp.stampedAt,
          },
    defaults: { ...state.defaults },
    changedDefaults: changedSafetyDefaults(state.environment, state.defaults),
    sends: {
      email: site.emailRule.route,
      emailNeedsTestInbox:
        state.defaults.email === "catch-all" && site.emailRule.route === "log",
      webhooks: webhookRuleOf(state).route,
    },
  };
}

/**
 * What Settings › Environments shows for the running site.
 *
 * @experimental
 */
export async function readEnvironmentSettings(
  deps: EnvironmentSettingsDeps
): Promise<EnvironmentSettingsView> {
  const { state } = deps;
  const ownDefaults = safetyDefaultsFor(state.environment);
  const [address, sends] = await Promise.all([
    ownDefaults.email === "catch-all"
      ? readCatchAllAddress(deps.meta)
      : Promise.resolve(null),
    listHeldSends(deps.meta),
  ]);
  const facts = siteEnvironmentFacts(state, {
    label: deps.label,
    productionStart: deps.productionStart,
    // The rule email follows: a config that sends email normally changes
    // the default, so the address is read wherever the rule could use it.
    emailRule: emailRuleOf(state, address),
  });
  const adopted = state.stamp?.adoptedFrom ?? null;
  return {
    ...facts,
    // The page's stamp names its project too: it is read by people who may
    // read settings.
    stamp: state.stamp === null ? null : stampView(state.stamp),
    adoptedFrom:
      adopted === null
        ? null
        : { ...stampView(adopted.stamp), adoptedAt: adopted.adoptedAt },
    held: deps.held,
    testInbox: ownDefaults.email === "catch-all" ? { address } : null,
    heldSends:
      !deps.sendsNow || sends.length > 0
        ? sends.map(send => ({
            id: send.id,
            title: send.title,
            recipients: send.recipients,
            dueAt: send.dueAt === null ? null : send.dueAt.toISOString(),
            words: heldSendWords(send.owner, send.kind),
          }))
        : null,
  };
}
