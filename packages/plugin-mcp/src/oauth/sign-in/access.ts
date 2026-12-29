/**
 * Whether AI apps may connect to this site now, how much a person may allow
 * one, and who may connect one.
 *
 * The first two follow from the site's AI access setting, as core
 * answers it: a level (`off`, `read-only`, `drafts` or `full`) and whether
 * agents are paused, while which the level is `off`. So the level says what
 * is allowed, and `paused` only which words a person is given. It is read on
 * every request, so a change applies to the next one. What can't be read
 * counts as off: an answer that never came, one in another shape, and a level
 * this version doesn't know.
 *
 * An app is allowed drafts at most, so `full` allows what `drafts` does.
 *
 * Who may connect one is a setting of the site's too, which core reads and
 * answers for the person asking; what can't be read counts as nobody.
 *
 * @module oauth/sign-in/access
 */
import type {
  AiAppPassHold,
  AiAppPassRefusal,
  PluginContext,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import type { AccessLevel } from "./ceiling";

/** Core's answer about the site's AI access, as far as sign-in reads it. */
export interface AiAccess {
  readonly level: string;
  readonly paused: boolean;
}

/** Asks core for the site's AI access now. */
export type AiAccessReader = (ctx: PluginContext) => Promise<AiAccess>;

/** Whether AI apps may connect to the site now, and to do how much at most. */
export type ConnectState =
  | { readonly open: true; readonly highestLevel: AccessLevel }
  /** AI access is off, or agents are paused. */
  | { readonly open: false; readonly reason: "off" | "paused" };

/** What a person may allow an app at most, by the site's level. */
const HIGHEST_LEVEL: ReadonlyMap<string, AccessLevel> = new Map([
  ["read-only", "read"],
  ["drafts", "draft"],
  ["full", "draft"],
]);

/** The answer's shape, checked: it decides who gets in. */
const AI_ACCESS = z.object({ level: z.string(), paused: z.boolean() });

/** The site's state from core's answer, whatever that answer is. */
export function connectStateOf(answer: unknown): ConnectState {
  const read = AI_ACCESS.safeParse(answer);
  if (!read.success) return { open: false, reason: "off" };
  // First, since a paused site's level is off too. One that says it is paused
  // at any other level contradicts itself, and is taken as paused.
  if (read.data.paused) return { open: false, reason: "paused" };
  const highestLevel = HIGHEST_LEVEL.get(read.data.level);
  return highestLevel === undefined
    ? { open: false, reason: "off" }
    : { open: true, highestLevel };
}

/** The site's state now. A read that fails is logged, and counts as off. */
export async function connectState(
  ctx: PluginContext,
  read: AiAccessReader
): Promise<ConnectState> {
  try {
    return connectStateOf(await read(ctx));
  } catch (error) {
    ctx.logger.warn("The site's AI access can't be read, so it counts as off", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { open: false, reason: "off" };
  }
}

/**
 * Asks core whether the person a request is signed in as may connect an AI
 * app, by the site's own setting of who may.
 */
export type MayConnectReader = (
  ctx: PluginRouteContext,
  request: Request
) => Promise<boolean>;

/**
 * Whether the person asking may connect an AI app now. An answer that can't
 * be had is logged, and counts as no.
 */
export async function mayConnect(
  ctx: PluginRouteContext,
  request: Request,
  ask: MayConnectReader
): Promise<boolean> {
  try {
    return (await ask(ctx, request)) === true;
  } catch (error) {
    ctx.logger.warn(
      "Who may connect AI apps can't be read, so nobody may for now",
      { error: error instanceof Error ? error.message : String(error) }
    );
    return false;
  }
}

/**
 * Core's refusals that end nothing: the site's AI access is off, or the
 * person may not connect apps at the moment. The connection stands and what
 * was presented is unspent, so the same code or token works once that changes.
 * Keyed by core's own type, so one core adds has to be added here.
 */
const PASSING_REFUSALS: Readonly<Record<AiAppPassHold, true>> = {
  "ai-access-off": true,
  "person-not-allowed": true,
};

/** Whether core refused only for now, so the app is told to try again. */
export function isPassingRefusal(
  reason: AiAppPassRefusal
): reason is AiAppPassHold {
  return Object.hasOwn(PASSING_REFUSALS, reason);
}
