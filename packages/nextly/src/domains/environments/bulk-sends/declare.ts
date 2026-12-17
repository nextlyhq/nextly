/**
 * Declaring a bulk or scheduled send: a feature about to send to many people,
 * or to send something scheduled for later (a newsletter, a campaign), asks
 * here first.
 *
 * On a production site that is not held the answer is to send it now, as the
 * feature would have, unless the same send already waits for a person. On any other site, and on a held one, the send is held
 * unsent and listed in Settings › Environments, until a person releases it
 * (the declarer's own release then sends it, its email following the site's
 * email rule) or discards it. Declaring the same send again holds it once.
 *
 * @module domains/environments/bulk-sends/declare
 * @experimental
 */

import { z } from "zod";

import { NextlyError } from "../../../errors";
import type { SiteEnvironment } from "../environments";

import { bulkSendKind } from "./registry";
import {
  HELD_SEND_LIMITS,
  heldSendIdFor,
  holdSend,
  storedOf,
  type DeclaringMeta,
} from "./store";

/** A bulk or scheduled send, as its declarer describes it. @experimental */
export interface BulkSendDeclaration {
  /** What kind of send it is, as declared with its release (`newsletter`). */
  kind: string;
  /** The declarer's own reference for this send: declaring it again holds it once. */
  ref: string;
  /** What the list calls it ("December newsletter"). */
  title: string;
  /** How many people it goes to. */
  recipients: number;
  /** When it is due to go, for a scheduled send. */
  dueAt?: Date;
}

/** What a declaration is answered: send it now, or it is held. @experimental */
export type BulkSendDecision =
  | { readonly held: false }
  | { readonly held: true; readonly id: string };

/** A declaration, checked at the boundary: it arrives from a plugin. */
const declarationSchema = z.object({
  kind: z.string().trim().min(1).max(HELD_SEND_LIMITS.kind),
  ref: z.string().min(1).max(HELD_SEND_LIMITS.ref),
  title: z.string().trim().min(1).max(HELD_SEND_LIMITS.title),
  recipients: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  dueAt: z
    .date()
    .refine(date => !Number.isNaN(date.getTime()), "Must be a valid date.")
    .optional(),
});

/** What a declaration reads: whether the site sends normally now, and where it holds. */
export interface DeclareDeps {
  meta: DeclaringMeta;
  /**
   * Whether the site sends such a send now: production, and not held.
   * Asked of the environment service and the held gate, never of the process.
   */
  sendsNow: () => Promise<boolean>;
  now: () => Date;
}

/**
 * Decide `declaration` from `owner`: send it now on a production site that is
 * not held, else hold it.
 *
 * @throws NextlyError (invalid input) when the declaration is malformed, or
 *   names a kind `owner` declared no release for: a held send nobody could
 *   release is refused when it is declared, not found later
 * @experimental
 */
export async function declareBulkSend(
  deps: DeclareDeps,
  owner: string,
  declaration: BulkSendDeclaration
): Promise<BulkSendDecision> {
  const parsed = declarationSchema.safeParse(declaration);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message: `A bulk send's declaration is malformed: ${parsed.error.issues
        .map(issue => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}.`,
      logContext: { owner },
    });
  }
  const { kind, ref, title, recipients, dueAt } = parsed.data;
  if (bulkSendKind(owner, kind) === undefined) {
    throw NextlyError.invalidInput({
      message: `No release is declared for bulk sends of kind "${kind}": declare one with ctx.site.bulkSends.handle("${kind}", …) when the plugin starts.`,
      logContext: { owner, kind },
    });
  }
  // A send already waiting for a person stays theirs to release or discard,
  // even once the site sends normally: answered held, never sent around them.
  const waiting = await heldSendIdFor(deps.meta, owner, kind, ref);
  if (waiting !== null) return Object.freeze({ held: true, id: waiting });
  if (await deps.sendsNow()) return Object.freeze({ held: false });
  const held = await holdSend(
    deps.meta,
    storedOf({
      owner,
      kind,
      ref,
      title,
      recipients,
      dueAt: dueAt ?? null,
      heldAt: deps.now(),
    })
  );
  return Object.freeze({ held: true, id: held.id });
}

/**
 * Whether a site in `state` and `mode` sends a declared send now: its
 * environment is production and it is not held. The one answer to it, which
 * the declaration and Settings › Environments both read. Pure.
 *
 * @experimental
 */
export function sendsNowIn(
  state: { readonly environment: SiteEnvironment },
  mode: { readonly held: boolean }
): boolean {
  return state.environment === "production" && !mode.held;
}

/**
 * Whether the running site sends a declared send now ({@link sendsNowIn}), as
 * the environment service and the held gate answer. A failure to decide
 * reaches the declarer, which then sends nothing.
 *
 * @experimental
 */
export async function siteSendsNow(): Promise<boolean> {
  // Loaded on the first ask, as every reader of the environment loads it.
  const [{ currentSiteEnvironment }, { siteHeldGate }] = await Promise.all([
    import("../current"),
    import("../held/gate"),
  ]);
  const [state, mode] = await Promise.all([
    currentSiteEnvironment(),
    siteHeldGate.now(),
  ]);
  return sendsNowIn(state, mode);
}
