/**
 * What signing an AI app in needs beyond this folder, and the one switch that
 * follows from it: sign-in is served only when every part is there.
 *
 * With a part missing, nothing of sign-in exists: no route, no metadata
 * naming an authorization server, no capability asked of the site. An app
 * that looks finds what it would find on a site without the plugin, never a
 * sign-in that starts and can't finish.
 *
 * {@link SHIPPED_SIGN_IN_PARTS} is what this version brings. Each part is
 * added there by the change that brings it. No plugin option sets one, so a
 * site can neither turn sign-in on early nor point a part at anything looser.
 *
 * @module oauth/sign-in/parts
 */
import type {
  CheckedAiAppPass,
  PluginContext,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import { CONSENT_PAGE_ADDRESS } from "../../admin/contract";
import { connectionRecorder } from "../../connections/recorder";
import type { ClientDocumentFetcher } from "../document-fetch";

import type { AiAccessReader, MayConnectReader } from "./access";
import type { AccessCeiling } from "./ceiling";

/** A connection a person just allowed, as it is recorded. */
export interface NewConnection {
  /** The id core knows the connection's pass by. */
  readonly connectionId: string;
  /** The person it acts for. */
  readonly userId: string;
  readonly app: {
    readonly clientId: string;
    /** As the app gave it: not verified. */
    readonly name: string;
    /** Who published its details, or null for an app added by hand. */
    readonly host: string | null;
    /**
     * The hash of the details the person was shown and agreed to
     * (`KnownApp.detailsHash`); a later sign-in compares the app's own to it.
     */
    readonly detailsHash: string | null;
  };
  /** What the person allowed: fixed from here on. */
  readonly ceiling: AccessCeiling;
  /** The door the connection is for, as its tokens name it. */
  readonly resource: string;
  /** Whether the app returns to the person's own computer. */
  readonly onThisComputer: boolean;
}

/** Why a connection was ended. */
export const ENDED_BECAUSE = [
  /** Its app was removed. */
  "removed",
  /** Its app was blocked. */
  "blocked",
  /** The person had more to the app than one may, and it was the longest unused. */
  "replaced",
  /** Its person, or somebody who manages AI access, revoked it. */
  "revoked",
  /** A code or refresh token of it came back a second time. */
  "token-reused",
  /**
   * Core ended its pass: the person's sessions were ended, they lost a role
   * they held at consent, its time was over, or another client used it.
   */
  "pass-over",
] as const;

/** Why a connection was ended. */
export type EndedBecause = (typeof ENDED_BECAUSE)[number];

/** Every connection of an app: by its client ID, or by its block. */
export type ConnectionsToEnd =
  | { readonly clientId: string }
  /** None once the block is lifted. */
  | { readonly blockId: string };

/** Keeps the record of connections, which decides whether one may be used. */
export interface ConnectionRecorder {
  /**
   * Record a connection, before its pass is made, so no pass ever stands
   * without a record.
   */
  record(ctx: PluginRouteContext, connection: NewConnection): Promise<void>;
  /**
   * Whether a connection may be used: it is on record, and not as ended. One
   * read by a unique key.
   */
  stands(ctx: PluginRouteContext, connectionId: string): Promise<boolean>;
  /**
   * Note that the app got tokens, and when they end. Answers `first` where it
   * hadn't any before, and `ended`, noting nothing, for a connection that
   * doesn't stand.
   */
  renewed(
    ctx: PluginRouteContext,
    connectionId: string,
    ends: { readonly passEndsAt: Date; readonly unusedEndsAt: Date }
  ): Promise<"first" | "again" | "ended">;
  /**
   * Mark a connection ended, so that it is over at every address of the site.
   * What is marked first stands. Answers whether this call did it.
   */
  ended(
    ctx: PluginContext,
    connectionId: string,
    because: EndedBecause
  ): Promise<boolean>;
  /**
   * Mark every connection of an app ended, whoever's they are and at whichever
   * address, in as many statements however many there are. Answers the ids of
   * some of them, whose passes are worth ending at once.
   */
  endAll(
    ctx: PluginRouteContext,
    which: ConnectionsToEnd
  ): Promise<readonly string[]>;
  /**
   * Mark ended what a person has of an app beyond the most they may have, now
   * that `connectionId` was picked up: the ones longest unused, counted from
   * their last renewal, or from when they were made. Never `connectionId`.
   * Answers the ones this call ended.
   */
  endBeyondMost(
    ctx: PluginRouteContext,
    connectionId: string
  ): Promise<
    readonly { readonly connectionId: string; readonly userId: string }[]
  >;
  /**
   * The details of the app this person was last shown and agreed to, or null
   * when they never connected it.
   */
  lastShown(
    ctx: PluginRouteContext,
    userId: string,
    clientId: string
  ): Promise<{ readonly detailsHash: string | null } | null>;
  /** Take back the record of a connection that was not made after all. */
  discard(ctx: PluginRouteContext, connectionId: string): Promise<void>;
}

/**
 * Serves one call an app makes at the door, as the person its pass acts for,
 * and able to do no more than the pass's ceiling: only in the collections it
 * names, and no change where it allows reading alone. `serve` is given the
 * caller to work as, and there is no other way for a call under a pass to
 * reach the site.
 */
export type CeilingHolder = <T>(
  ctx: PluginRouteContext,
  pass: CheckedAiAppPass,
  serve: (held: PluginRouteContext) => Promise<T>
) => Promise<T>;

/** Everything sign-in is served with. */
export interface SignInParts {
  readonly recorder: ConnectionRecorder;
  /** Asks core for the site's AI access setting, on every request. */
  readonly aiAccess: AiAccessReader;
  /** Asks core whether the person asking may connect an app, every time. */
  readonly mayConnect: MayConnectReader;
  /**
   * The consent page's path on this site, inside the admin. It is opened with
   * the request it is to answer in `request`.
   */
  readonly consentPage: string;
  /** Fetches an app's published details, refusing private addresses. */
  readonly fetchDocument: ClientDocumentFetcher;
  /** The hostnames the site's media is served from, beside its own. */
  readonly storageHosts: (ctx: PluginContext) => readonly string[];
  /** The MCP endpoint accepts the tokens sign-in issues. */
  readonly doorTakesPasses: true;
  /** Holds every call under a pass to what its person allowed. */
  readonly holdToCeiling: CeilingHolder;
}

/** Every part's name; keyed so a new part must be added here. */
const PART_NAMES: Readonly<Record<keyof SignInParts, true>> = {
  recorder: true,
  aiAccess: true,
  mayConnect: true,
  consentPage: true,
  fetchDocument: true,
  storageHosts: true,
  doorTakesPasses: true,
  holdToCeiling: true,
};

/** The parts this version of the plugin brings. */
export const SHIPPED_SIGN_IN_PARTS: Partial<SignInParts> = {
  recorder: connectionRecorder,
  consentPage: CONSENT_PAGE_ADDRESS,
};

/** `parts` when every one is there, or null: sign-in is then not served. */
export function completeSignInParts(
  parts: Partial<SignInParts>
): SignInParts | null {
  const isComplete = (some: Partial<SignInParts>): some is SignInParts =>
    (Object.keys(PART_NAMES) as (keyof SignInParts)[]).every(
      name => some[name] !== undefined
    );
  return isComplete(parts) ? parts : null;
}
