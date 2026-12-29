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
}

/** Keeps the record of connections. */
export interface ConnectionRecorder {
  /**
   * Record a connection, before its pass is made, so no pass ever stands
   * without a record.
   */
  record(ctx: PluginRouteContext, connection: NewConnection): Promise<void>;
  /**
   * The same person's other connections to the same app that still stand, by
   * the one order all of them were recorded in, whoever asks: the ids of those
   * recorded before `connectionId`, and whether any was recorded after it.
   * Null when `connectionId` no longer stands itself: whoever ended it may
   * have come before its pass was made, and so ended no pass.
   */
  othersOf(
    ctx: PluginRouteContext,
    connectionId: string
  ): Promise<{
    readonly earlier: readonly string[];
    readonly later: boolean;
  } | null>;
  /**
   * Note that the app has its tokens, which end at `endsAt` whatever their
   * use. Told each time it gets some; the first time is the one kept.
   */
  pickedUp(
    ctx: PluginRouteContext,
    connectionId: string,
    endsAt: Date
  ): Promise<void>;
  /**
   * Note that a connection's pass has been ended, and by which block of its
   * app, where one did. What is noted first stands.
   */
  ended(
    ctx: PluginRouteContext,
    connectionId: string,
    blockId?: string
  ): Promise<void>;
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
  /**
   * The ids of the connections that still stand of the app with this client
   * ID, whoever's they are.
   */
  connectionsOf(
    ctx: PluginRouteContext,
    clientId: string
  ): Promise<readonly string[]>;
  /**
   * The ids of the connections that still stand of the app this block blocks;
   * none once the block is lifted. The block and the connections are read in
   * one statement, and that is what makes them its own: while a block stands
   * nobody connects its app, so none of them was made after it was lifted,
   * whenever they are then ended.
   */
  connectionsUnder(
    ctx: PluginRouteContext,
    blockId: string
  ): Promise<readonly string[]>;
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
