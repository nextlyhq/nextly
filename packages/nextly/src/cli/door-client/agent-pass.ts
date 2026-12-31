/**
 * An agent's pass to a saved site: asked of the site with the person's sign-in, kept beside that
 * sign-in in this machine's store, and used again for the agent's next runs while it has time
 * left, so everything one agent does through it is one agent session on the site.
 *
 * - A kept pass is read through `KeptPassSchema`: an entry it cannot read, or one ended or about
 *   to end, is not used, and is dropped the next time the sign-in is kept.
 * - A new pass is asked for at `POST {api}/cli-sign-in/agent-pass`, which answers the pass in the
 *   mutation envelope; the token is kept, never printed.
 * - The person's own sign-in token goes only to that route: every call to the command door
 *   carries the pass.
 *
 * @module cli/door-client/agent-pass
 * @experimental
 */
import { z } from "zod";

import { keptCopyOf } from "../commands/login-renew";
import {
  callSite,
  type SiteAnswer,
  type SiteFetch,
} from "../commands/login-site";
import type { SignInStore, StoredSignIn } from "../keychain";
import { withRenewalLock } from "../keychain/renewal-lock";

/** A pass with less time left than this is replaced, so a run never meets its end midway. */
const REPLACE_BEFORE_MS = 5 * 60_000;

/** A kept pass, as this machine keeps it. */
const KeptPassSchema = z.object({
  credentialId: z.string().min(1).max(200),
  accessToken: z.string().min(1).max(4096),
  endsAt: z.string().max(64),
});

/** A kept pass, read. */
export type KeptPass = z.infer<typeof KeptPassSchema>;

/** The site's answer to asking for a pass: the pass in the mutation envelope. */
const IssuedPassSchema = z.object({
  item: z.object({
    credentialId: z.string().min(1).max(200),
    accessToken: z.string().min(1).max(4096),
    expiresAt: z.string().max(64),
  }),
});

/** Every pass kept beside `signIn` that can be read, by agent. */
function keptPasses(signIn: StoredSignIn): Map<string, KeptPass> {
  const kept = new Map<string, KeptPass>();
  for (const [agent, value] of Object.entries(signIn.agentPasses ?? {})) {
    const read = KeptPassSchema.safeParse(value);
    if (read.success) kept.set(agent, read.data);
  }
  return kept;
}

/** Whether `pass` still has time for a run starting at `now`. */
function hasTimeLeft(pass: KeptPass, now: number): boolean {
  const endsAt = Date.parse(pass.endsAt);
  return Number.isFinite(endsAt) && endsAt - REPLACE_BEFORE_MS > now;
}

/**
 * The pass kept beside `signIn` for `agent`, where it has time left for a run starting at
 * `now`; undefined otherwise.
 *
 * @experimental
 */
export function keptPassFor(
  signIn: StoredSignIn,
  agent: string,
  now: number
): KeptPass | undefined {
  const pass = keptPasses(signIn).get(agent);
  return pass !== undefined && hasTimeLeft(pass, now) ? pass : undefined;
}

/**
 * `signIn` with `pass` kept for `agent`, or with the agent's pass taken away where `pass` is
 * undefined; every other pass with time left is kept, and every one ended is dropped.
 *
 * @experimental
 */
export function withAgentPass(
  signIn: StoredSignIn,
  agent: string,
  pass: KeptPass | undefined,
  now: number
): StoredSignIn {
  const passes: Record<string, KeptPass> = {};
  for (const [other, kept] of keptPasses(signIn)) {
    if (other !== agent && hasTimeLeft(kept, now)) passes[other] = kept;
  }
  if (pass !== undefined) passes[agent] = pass;
  const { agentPasses: _replaced, ...rest } = signIn;
  return Object.keys(passes).length === 0
    ? rest
    : { ...rest, agentPasses: passes };
}

/** What asking the site for a pass came to. */
export type AskedPass =
  | { kind: "issued"; pass: KeptPass }
  | { kind: "unreachable" }
  | { kind: "refused"; answer: SiteAnswer };

/**
 * Asks the site at `site` for a pass named `agentName`, made from the sign-in whose token is
 * `signInToken`.
 *
 * @experimental
 */
export async function askForPass(
  fetcher: SiteFetch,
  site: string,
  signInToken: string,
  agentName: string,
  headers: Readonly<Record<string, string>>
): Promise<AskedPass> {
  const answer = await callSite(fetcher, site, "/cli-sign-in/agent-pass", {
    bearer: signInToken,
    body: { agentName },
    headers,
  });
  if (answer === null) return { kind: "unreachable" };
  if (answer.status !== 201) return { kind: "refused", answer };
  const issued = IssuedPassSchema.safeParse(answer.body);
  if (!issued.success) return { kind: "refused", answer };
  const { credentialId, accessToken, expiresAt } = issued.data.item;
  return {
    kind: "issued",
    pass: { credentialId, accessToken, endsAt: expiresAt },
  };
}

/**
 * Keeps the agent's pass (or its absence) beside the sign-in `signIn` names, in `store`. Made
 * holding the lock a renewal of that sign-in takes, to the copy kept now, matched by its
 * credential: another command may have renewed it while the pass was asked for, and writing the
 * copy this run started with back over it would hand the next renewal a refresh token already
 * spent, which ends the whole sign-in. A sign-in no longer kept (a later login replaced it) is
 * left alone. A store that cannot keep it, or a lock held too long, leaves the run to use its pass
 * this once: the next run asks for another.
 *
 * @experimental
 */
export async function keepAgentPass(
  store: Pick<SignInStore, "readEach" | "write">,
  settingsFolder: string,
  signIn: StoredSignIn,
  agent: string,
  pass: KeptPass | undefined,
  now: number
): Promise<void> {
  try {
    await withRenewalLock(settingsFolder, signIn.issuer, async () => {
      const kept = await keptCopyOf(store, signIn);
      if (kept === undefined) return;
      await store.write(withAgentPass(kept, agent, pass, now));
    });
  } catch {
    // Keeping it is for the next run's sake; this run goes on with the pass it has.
  }
}
