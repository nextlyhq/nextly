/**
 * An approval request a held run waits on, read back from the site that holds
 * it, so the command line can follow it while a person decides.
 *
 * The site answers its caller's own requests only (the sign-in that asked,
 * and the agent passes made from it). Everything it sends is bounded and
 * read as text, as every answer from a site's door is: nothing it says can
 * rewrite what the person reads.
 *
 * @module cli/door-client/approval-on-site
 */
import { z } from "zod";

import { callSite, terminalText, type SiteFetch } from "../commands/login-site";
import { siteCallFailed } from "../errors/areas/sites";
import type { ApprovalState } from "../render/json-document";

import { doorHeaders } from "./discovery";
import { doorRefusal, type ReachedSite } from "./site-run";

/** Where a request stands, in the approval page's words, as the site sends them. */
const APPROVAL_STATES = [
  "waiting",
  "approved",
  "refused",
  "withdrawn",
  "expired",
  "out of date",
  "ran",
  "failed",
] as const satisfies readonly ApprovalState[];

/**
 * How one operation's run ended, as a site keeps it: once an approval request ran, and for each
 * operation of a plan that ran at once.
 *
 * @experimental
 */
export const ItemResultSchema = z.object({
  operation: z.string().max(200),
  status: z.string().max(40),
  exitCode: z.number().int(),
  // What the operation answered, read as its own `text` reads it once followed; never a secret,
  // which a run hands over to the approving person's page alone.
  result: z.unknown().optional(),
  // The background run a long operation started, which has no result yet: its ID is how the
  // caller follows or cancels it (`nextly jobs get <id>`).
  job: z.string().max(100).optional(),
  error: z
    .object({ code: z.string().max(100), message: z.string().max(2000) })
    .optional(),
});

/** The request as its caller reads it (`GET /api/command/approvals/<id>`). */
const ApprovalViewSchema = z.object({
  id: z.string().max(100),
  state: z.enum(APPROVAL_STATES),
  link: z.string().max(2048),
  expiresAt: z.string().max(64),
  // A long title is cut to show, never a reason to lose the request.
  summary: z
    .object({
      title: z
        .string()
        .max(20_000)
        .transform(text => text.slice(0, 500)),
    })
    .nullable(),
  errorCode: z.string().max(100).nullable(),
  result: z.array(ItemResultSchema).max(500).nullable(),
});

/**
 * An approval request as the command line follows it: where it stands, its
 * page, what it asks, and how its run ended once it ran.
 *
 * @experimental
 */
export interface SiteApproval {
  readonly id: string;
  readonly state: ApprovalState;
  readonly link: string;
  readonly expiresAt: string;
  /** What it asks, in one line, or null where the site gave none. */
  readonly summary: string | null;
  /** Why it ended where it failed or ended out of date, as the site names it. */
  readonly errorCode: string | null;
  readonly result: readonly z.output<typeof ItemResultSchema>[] | null;
}

/**
 * Reads the approval request `id` from `site` with the caller's `token`, ended early by `signal`.
 *
 * @throws CliError naming why the site refused the read, or why it failed.
 * @experimental
 */
export async function approvalOnSite(
  site: Pick<ReachedSite, "saved">,
  token: string,
  id: string,
  fetcher: SiteFetch,
  signal?: AbortSignal
): Promise<SiteApproval> {
  const answer = await callSite(
    fetcher,
    site.saved.url,
    `/command/approvals/${encodeURIComponent(id)}`,
    {
      method: "GET",
      bearer: token,
      headers: doorHeaders(),
      // A person who stops waiting ends the read in flight too.
      ...(signal === undefined ? {} : { signal }),
    }
  );
  if (answer === null) {
    throw siteCallFailed(site.saved.url, null, { code: null, message: null });
  }
  if (answer.status !== 200) throw doorRefusal(site.saved, answer);
  const parsed = ApprovalViewSchema.safeParse(answer.body);
  if (!parsed.success) {
    throw siteCallFailed(site.saved.url, answer.status, {
      code: null,
      message: "It did not say where the approval request stands.",
    });
  }
  const view = parsed.data;
  return {
    id: terminalText(view.id),
    state: view.state,
    link: view.link,
    expiresAt: terminalText(view.expiresAt),
    summary: view.summary === null ? null : terminalText(view.summary.title),
    errorCode: view.errorCode === null ? null : terminalText(view.errorCode),
    result: view.result,
  };
}
