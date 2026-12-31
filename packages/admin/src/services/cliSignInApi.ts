/**
 * The admin's calls behind the two command line sign-in pages
 * (@experimental): reading what a command line on another device asks, and
 * approving or denying it as the signed-in person.
 *
 * Every call carries the person's session and goes through the shared
 * `fetcher`, so a refusal arrives as the canonical error envelope, read with
 * `parseApiError`. Nothing here sees a token: the browser sign-in's approval
 * answers with the address to send the browser to, which carries a one-use
 * code only the command line that started the sign-in can spend.
 */
import { fetcher } from "../lib/api/fetcher";
import type { ActionResponse } from "../lib/api/response-types";

/** What a sign-in page shows of a command line asking to sign in. */
export interface CliSignInDetails {
  flow: "browser" | "phone";
  /** The machine's name, as the command line gave it. */
  machine: string | null;
  /** Its operating system, as the command line gave it. */
  system: string | null;
  /** Roughly where it asked from, when the site can tell. */
  place: string | null;
  /** The phone sign-in's code, to compare with the terminal's. */
  userCode: string | null;
  /** ISO 8601: when it asked. */
  startedAt: string;
  /** ISO 8601: when the request ends unanswered. */
  expiresAt: string;
}

const post = (path: string, body: unknown = {}) =>
  fetcher<ActionResponse<{ redirect?: string }>>(
    path,
    { method: "POST", body: JSON.stringify(body) },
    true
  );

/** A browser sign-in, by the request id in the page's address. */
export function describeBrowserSignIn(
  requestId: string
): Promise<CliSignInDetails> {
  return fetcher<CliSignInDetails>(
    `/cli-sign-in/browser/${encodeURIComponent(requestId)}`,
    {},
    true
  );
}

/** Approve a browser sign-in: the address the browser goes to next. */
export async function approveBrowserSignIn(requestId: string): Promise<string> {
  const result = await post(
    `/cli-sign-in/browser/${encodeURIComponent(requestId)}/approve`
  );
  return result.redirect ?? "";
}

/** Deny a browser sign-in: the address that tells the command line so. */
export async function denyBrowserSignIn(requestId: string): Promise<string> {
  const result = await post(
    `/cli-sign-in/browser/${encodeURIComponent(requestId)}/deny`
  );
  return result.redirect ?? "";
}

/** The phone sign-in waiting for the code the person typed or followed. */
export function findPhoneSignIn(code: string): Promise<CliSignInDetails> {
  return fetcher<CliSignInDetails>(
    "/cli-sign-in/phone/find",
    { method: "POST", body: JSON.stringify({ code }) },
    true
  );
}

/** Approve the phone sign-in with this code. */
export async function approvePhoneSignIn(code: string): Promise<void> {
  await post("/cli-sign-in/phone/approve", { code });
}

/** Deny the phone sign-in with this code. */
export async function denyPhoneSignIn(code: string): Promise<void> {
  await post("/cli-sign-in/phone/deny", { code });
}
